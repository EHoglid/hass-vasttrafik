"""Async client for the Västtrafik Journey Planner v4 and Störning v1 APIs."""

from __future__ import annotations

import logging
import time
from dataclasses import dataclass
from datetime import datetime
from hashlib import sha256
from typing import Any

from aiohttp import ClientError, ClientSession

_LOGGER = logging.getLogger(__name__)

TOKEN_URL = "https://ext-api.vasttrafik.se/token"
API_BASE_URL = "https://ext-api.vasttrafik.se/pr/v4"
TRAFFIC_SITUATIONS_BASE_URL = "https://ext-api.vasttrafik.se/ts/v1"
MAX_DEPARTURE_PAGES = 100

LEVEL_INFO = "info"
LEVEL_WARNING = "warning"
LEVEL_SEVERE = "severe"
LEVEL_RANK = {LEVEL_INFO: 0, LEVEL_WARNING: 1, LEVEL_SEVERE: 2}
# Störning v1 does not document its severity values, so match loosely and
# treat anything unknown as informational.
_SEVERE_VALUES = {
    "severe",
    "verysevere",
    "serious",
    "veryserious",
    "high",
    "critical",
}
_WARNING_VALUES = {"normal", "medium", "moderate", "warning"}


def _bounded_int(value: Any, default: int, minimum: int, maximum: int) -> int:
    """Convert a stored option to an integer within API limits."""
    try:
        return max(minimum, min(maximum, int(value)))
    except (TypeError, ValueError):
        return default


class VasttrafikApiError(Exception):
    """Base exception for Västtrafik API errors."""


class VasttrafikAuthenticationError(VasttrafikApiError):
    """Raised when Västtrafik rejects the credentials."""


class VasttrafikForbiddenError(VasttrafikApiError):
    """Raised when the application is not subscribed to an API."""


@dataclass(frozen=True, slots=True)
class StopArea:
    """A Västtrafik stop area."""

    gid: str
    name: str


@dataclass(frozen=True, slots=True)
class Departure:
    """A normalized departure from a stop area."""

    line: str
    line_name: str
    line_background_color: str | None
    line_foreground_color: str | None
    line_border_color: str | None
    direction: str
    planned_time: datetime
    estimated_time: datetime
    platform: str | None
    cancelled: bool
    transport_mode: str | None
    is_wheelchair_accessible: bool | None
    line_gid: str | None = None
    journey_gid: str | None = None
    stop_point_gid: str | None = None

    @property
    def delay_minutes(self) -> int:
        """Return the delay compared with the planned time."""
        difference = self.estimated_time - self.planned_time
        return round(difference.total_seconds() / 60)


@dataclass(frozen=True, slots=True)
class SituationLine:
    """A line affected by a traffic situation."""

    gid: str | None
    designation: str
    name: str
    background_color: str | None
    text_color: str | None
    affected_stop_point_gids: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class SituationStopPoint:
    """A stop point affected by a traffic situation."""

    gid: str | None
    name: str
    short_name: str | None
    stop_area_gid: str | None


@dataclass(frozen=True, slots=True)
class TrafficSituation:
    """A normalized Störning v1 traffic situation."""

    id: str
    situation_number: str
    title: str
    description: str
    severity: str | None
    start_time: datetime | None
    end_time: datetime | None
    lines: tuple[SituationLine, ...]
    journey_gids: tuple[str, ...]
    stop_points: tuple[SituationStopPoint, ...]

    @property
    def level(self) -> str:
        """Return the severity as info, warning, or severe."""
        return severity_level(self.severity)

    def is_active(self, now: datetime) -> bool:
        """Return whether the situation is in effect at the given time."""
        if self.start_time is not None and now < self.start_time:
            return False
        return self.end_time is None or now < self.end_time

    def affects(self, departure: Departure) -> bool:
        """Return whether the situation applies to a departure."""
        if self.journey_gids:
            return (
                departure.journey_gid is not None
                and departure.journey_gid in self.journey_gids
            )
        for line in self.lines:
            if not line.gid or line.gid != departure.line_gid:
                continue
            if (
                line.affected_stop_point_gids
                and departure.stop_point_gid is not None
                and departure.stop_point_gid
                not in line.affected_stop_point_gids
            ):
                continue
            return True
        return False


def severity_level(severity: str | None) -> str:
    """Normalize a Störning v1 severity value."""
    value = (severity or "").replace("_", "").replace("-", "").lower()
    if value in _SEVERE_VALUES:
        return LEVEL_SEVERE
    if value in _WARNING_VALUES:
        return LEVEL_WARNING
    return LEVEL_INFO


def _parse_datetime(value: str) -> datetime:
    """Parse an RFC 3339 timestamp."""
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def _parse_optional_datetime(value: Any) -> datetime | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        return _parse_datetime(value)
    except ValueError:
        return None


def _optional_str(value: Any) -> str | None:
    return str(value) if value not in (None, "") else None


def _color(value: Any) -> str | None:
    """Return a CSS hex color; Störning v1 omits the leading '#'."""
    color = _optional_str(value)
    if color and not color.startswith("#"):
        return f"#{color}"
    return color


def _parse_situation_line(line: dict[str, Any]) -> SituationLine:
    return SituationLine(
        gid=_optional_str(line.get("gid")),
        designation=str(line.get("designation") or line.get("name") or "?"),
        name=str(line.get("name") or ""),
        background_color=_color(line.get("backgroundColor")),
        text_color=_color(line.get("textColor")),
        affected_stop_point_gids=tuple(
            str(gid) for gid in line.get("affectedStopPointGids") or () if gid
        ),
    )


def _situation_id(number: str, item: dict[str, Any]) -> str:
    """Return a stable, unique situation identifier.

    Västtrafik reuses one situation number for several entries, for example
    one per affected line, so the creation time is used to tell them apart.
    """
    source = str(item.get("creationTime") or item.get("title") or "")
    if not source:
        return number
    return f"{number}-{sha256(source.encode()).hexdigest()[:8]}"


def parse_traffic_situations(payload: Any) -> list[TrafficSituation]:
    """Normalize a Störning v1 traffic situation list."""
    if not isinstance(payload, list):
        return []

    situations: dict[str, TrafficSituation] = {}
    for item in payload:
        if not isinstance(item, dict):
            continue
        number = _optional_str(item.get("situationNumber"))
        if number is None:
            continue
        situation_id = _situation_id(number, item)
        if situation_id in situations:
            continue

        lines: dict[str, SituationLine] = {}
        journey_gids: list[str] = []
        raw_lines = list(item.get("affectedLines") or [])
        for journey in item.get("affectedJourneys") or []:
            if not isinstance(journey, dict):
                continue
            if journey.get("gid"):
                journey_gids.append(str(journey["gid"]))
            if isinstance(journey.get("line"), dict):
                raw_lines.append(journey["line"])
        for raw_line in raw_lines:
            if not isinstance(raw_line, dict):
                continue
            line = _parse_situation_line(raw_line)
            lines.setdefault(line.gid or line.designation, line)

        situations[situation_id] = TrafficSituation(
            id=situation_id,
            situation_number=number,
            title=str(item.get("title") or ""),
            description=str(item.get("description") or ""),
            severity=_optional_str(item.get("severity")),
            start_time=_parse_optional_datetime(item.get("startTime")),
            end_time=_parse_optional_datetime(item.get("endTime")),
            lines=tuple(lines.values()),
            journey_gids=tuple(dict.fromkeys(journey_gids)),
            stop_points=tuple(
                SituationStopPoint(
                    gid=_optional_str(stop.get("gid")),
                    name=str(
                        stop.get("name") or stop.get("stopAreaName") or ""
                    ),
                    short_name=_optional_str(stop.get("shortName")),
                    stop_area_gid=_optional_str(stop.get("stopAreaGid")),
                )
                for stop in item.get("affectedStopPoints") or []
                if isinstance(stop, dict)
            ),
        )

    return list(situations.values())


def _line_sort_key(designation: str) -> tuple[int, int, str]:
    if designation.isdigit():
        return (0, int(designation), "")
    return (1, 0, designation.lower())


def sorted_line_designations(
    situations: list[TrafficSituation],
) -> list[str]:
    """Return the unique line designations affected by situations."""
    designations = {
        line.designation
        for situation in situations
        for line in situation.lines
    }
    return sorted(designations, key=_line_sort_key)


def situation_attributes(
    situation: TrafficSituation,
    platforms: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Serialize a situation for entity attributes and events.

    ``platforms`` maps stop-point GIDs to platform names at this stop.
    """
    platforms = platforms or {}
    lines = sorted(
        situation.lines, key=lambda line: _line_sort_key(line.designation)
    )
    return {
        "id": situation.id,
        "situation_number": situation.situation_number,
        "title": situation.title,
        "description": situation.description,
        "severity": situation.severity,
        "level": situation.level,
        "start": situation.start_time.isoformat()
        if situation.start_time
        else None,
        "end": situation.end_time.isoformat() if situation.end_time else None,
        "lines": list(dict.fromkeys(line.designation for line in lines)),
        "line_details": [
            {
                "designation": line.designation,
                "name": line.name,
                "background_color": line.background_color,
                "text_color": line.text_color,
            }
            for line in lines
        ],
        "platforms": sorted(
            {
                platforms[gid]
                for gid in (
                    *(stop.gid for stop in situation.stop_points),
                    *(
                        gid
                        for line in situation.lines
                        for gid in line.affected_stop_point_gids
                    ),
                )
                if gid in platforms
            }
        ),
    }


def platforms_by_stop_point(departures: list[Departure]) -> dict[str, str]:
    """Map stop-point GIDs to platform names seen in departures."""
    return {
        departure.stop_point_gid: departure.platform
        for departure in departures
        if departure.stop_point_gid and departure.platform
    }


def parse_departures(payload: dict[str, Any]) -> list[Departure]:
    """Normalize a Journey Planner departures response."""
    departures: list[Departure] = []
    for item in payload.get("results", []):
        planned = item.get("plannedTime")
        if not planned:
            continue

        journey = item.get("serviceJourney") or {}
        line = journey.get("line") or {}
        direction_details = journey.get("directionDetails") or {}
        stop_point = item.get("stopPoint") or {}
        platform = stop_point.get("platform") or {}
        estimated = item.get("estimatedTime") or planned

        try:
            planned_time = _parse_datetime(planned)
            estimated_time = _parse_datetime(estimated)
        except ValueError:
            continue

        departures.append(
            Departure(
                line=str(line.get("designation") or line.get("name") or "?"),
                line_name=str(line.get("name") or ""),
                line_background_color=line.get("backgroundColor"),
                line_foreground_color=line.get("foregroundColor"),
                line_border_color=line.get("borderColor"),
                direction=str(
                    direction_details.get("shortDirection")
                    or journey.get("direction")
                    or ""
                ),
                planned_time=planned_time,
                estimated_time=estimated_time,
                platform=(
                    str(platform.get("name"))
                    if isinstance(platform, dict) and platform.get("name")
                    else (
                        str(platform)
                        if isinstance(platform, str) and platform
                        else None
                    )
                ),
                cancelled=bool(item.get("isCancelled", False)),
                transport_mode=line.get("transportMode"),
                is_wheelchair_accessible=(
                    item.get("isWheelchairAccessible")
                    if "isWheelchairAccessible" in item
                    else line.get("isWheelchairAccessible")
                ),
                line_gid=_optional_str(line.get("gid")),
                journey_gid=_optional_str(journey.get("gid")),
                stop_point_gid=_optional_str(stop_point.get("gid")),
            )
        )

    return departures


class VasttrafikClient:
    """Client for authentication, stop search, and departure boards."""

    def __init__(
        self, session: ClientSession, client_id: str, client_secret: str
    ) -> None:
        self._session = session
        self._client_id = client_id
        self._client_secret = client_secret
        self._access_token: str | None = None
        self._expires_at = 0.0

    async def async_authenticate(self) -> None:
        """Fetch and cache an access token."""
        try:
            async with self._session.post(
                TOKEN_URL,
                data={
                    "grant_type": "client_credentials",
                    "client_id": self._client_id,
                    "client_secret": self._client_secret,
                },
            ) as response:
                if response.status in (400, 401, 403):
                    _LOGGER.warning(
                        "Västtrafik rejected the API credentials (HTTP %s)",
                        response.status,
                    )
                    raise VasttrafikAuthenticationError(
                        "Invalid API credentials"
                    )
                response.raise_for_status()
                data = await response.json()
        except VasttrafikAuthenticationError:
            raise
        except (ClientError, TimeoutError) as err:
            _LOGGER.error(
                "Could not connect to Västtrafik token endpoint: %s", err
            )
            raise VasttrafikApiError(
                "Could not connect to Västtrafik"
            ) from err

        token = data.get("access_token")
        if not token:
            _LOGGER.error(
                "Västtrafik token response contained no access_token"
            )
            raise VasttrafikAuthenticationError(
                "Token response contained no token"
            )
        self._access_token = token
        lifetime = int(data.get("expires_in", 3600))
        self._expires_at = time.monotonic() + lifetime - 300
        _LOGGER.debug(
            "Authenticated with Västtrafik, token valid for %ss", lifetime
        )

    async def _async_headers(self) -> dict[str, str]:
        if self._access_token is None or time.monotonic() >= self._expires_at:
            await self.async_authenticate()
        return {"Authorization": f"Bearer {self._access_token}"}

    async def _async_get(
        self,
        path: str,
        params: dict[str, str | int | bool],
        base_url: str = API_BASE_URL,
    ) -> Any:
        try:
            async with self._session.get(
                f"{base_url}{path}",
                headers=await self._async_headers(),
                params=params,
            ) as response:
                if response.status == 401:
                    self._access_token = None
                    _LOGGER.warning(
                        "Västtrafik access token was rejected on %s", path
                    )
                    raise VasttrafikAuthenticationError(
                        "Access token was rejected"
                    )
                if response.status == 403:
                    raise VasttrafikForbiddenError(
                        "The application has no access to this API"
                    )
                response.raise_for_status()
                return await response.json()
        except (VasttrafikAuthenticationError, VasttrafikForbiddenError):
            raise
        except (ClientError, TimeoutError) as err:
            _LOGGER.error(
                "Could not fetch Västtrafik data from %s: %s", path, err
            )
            raise VasttrafikApiError(
                "Could not fetch Västtrafik data"
            ) from err

    async def async_search_stops(self, query: str) -> list[StopArea]:
        """Search for stop areas by name."""
        query = query.strip()
        if not query:
            return []
        payload = await self._async_get(
            "/locations/by-text",
            {"q": query, "types": "stoparea", "limit": 10},
        )
        return [
            StopArea(gid=item["gid"], name=item["name"])
            for item in payload.get("results", [])
            if item.get("locationType") == "stoparea"
            and item.get("gid")
            and item.get("name")
        ]

    async def async_get_departures(self, stop_gid: str) -> list[Departure]:
        """Return all upcoming departures from a stop area."""
        return await self.async_get_departures_with_options(stop_gid, {})

    async def async_get_departures_with_options(
        self, stop_gid: str, options: dict[str, Any]
    ) -> list[Departure]:
        """Return all upcoming departures using configured API options."""
        departures: list[Departure] = []
        offset = 0
        page_count = 0

        while True:
            page_count += 1
            if page_count > MAX_DEPARTURE_PAGES:
                raise VasttrafikApiError(
                    "Västtrafik returned too many departure pages"
                )

            params: dict[str, str | int | bool] = {
                "timeSpanInMinutes": _bounded_int(
                    options.get("time_span_in_minutes"), 60, 0, 1440
                ),
                "maxDeparturesPerLineAndDirection": _bounded_int(
                    options.get("max_departures_per_line_and_direction"),
                    2,
                    1,
                    20,
                ),
                "limit": _bounded_int(options.get("api_limit"), 10, 1, 100),
                "offset": offset,
            }
            query_keys = {
                "start_date_time": "startDateTime",
                "platforms": "platforms",
                "direction_gid": "directionGid",
            }
            for option_key, query_key in query_keys.items():
                if options.get(option_key):
                    params[query_key] = str(options[option_key])
            if options.get("include_occupancy"):
                params["includeOccupancy"] = True

            payload = await self._async_get(
                f"/stop-areas/{stop_gid}/departures",
                params,
            )
            page = payload.get("results", [])
            departures.extend(parse_departures(payload))

            links = payload.get("links") or {}
            if not page or not links.get("next"):
                break
            next_offset = offset + len(page)
            if next_offset <= offset:
                raise VasttrafikApiError(
                    "Västtrafik returned invalid departure pagination"
                )
            offset = next_offset

        return departures

    async def async_get_stop_area_traffic_situations(
        self, stop_gid: str
    ) -> list[TrafficSituation]:
        """Return current and planned traffic situations for a stop area."""
        payload = await self._async_get(
            f"/traffic-situations/stoparea/{stop_gid}",
            {},
            TRAFFIC_SITUATIONS_BASE_URL,
        )
        return parse_traffic_situations(payload)
