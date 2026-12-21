"""Tests for Västtrafik API response normalization."""

import asyncio
import importlib.util
import sys
from datetime import UTC, datetime
from pathlib import Path

import pytest

API_PATH = (
    Path(__file__).parents[1]
    / "custom_components"
    / "vasttrafik_timetable"
    / "api.py"
)
SPEC = importlib.util.spec_from_file_location("vasttrafik_api", API_PATH)
assert SPEC is not None and SPEC.loader is not None
API = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = API
SPEC.loader.exec_module(API)


def _run_async(coroutine):
    """Run a coroutine without leaving pytest without a current loop."""
    loop = asyncio.new_event_loop()
    try:
        return loop.run_until_complete(coroutine)
    finally:
        loop.close()
        asyncio.set_event_loop(asyncio.new_event_loop())


def test_parse_departures() -> None:
    """Parse the documented Journey Planner v4 departure shape."""
    departures = API.parse_departures(
        {
            "results": [
                {
                    "serviceJourney": {
                        "gid": "9015014500600123",
                        "line": {
                            "gid": "9011014500600000",
                            "name": "Spårvagn 6",
                            "designation": "6",
                            "backgroundColor": "#00f0da",
                            "foregroundColor": "#00435c",
                            "borderColor": "#00435c",
                            "transportMode": "tram",
                            "isWheelchairAccessible": True,
                        },
                        "direction": "Kortedala",
                        "directionDetails": {
                            "shortDirection": "Kortedala torg"
                        },
                    },
                    "plannedTime": "2026-09-16T14:00:00+02:00",
                    "estimatedTime": "2026-09-16T14:03:00+02:00",
                    "stopPoint": {
                        "gid": "9022014004490002",
                        "platform": {"name": "B"},
                    },
                    "isCancelled": False,
                }
            ]
        }
    )

    assert len(departures) == 1
    assert departures[0].line == "6"
    assert departures[0].line_gid == "9011014500600000"
    assert departures[0].journey_gid == "9015014500600123"
    assert departures[0].stop_point_gid == "9022014004490002"
    assert departures[0].line_name == "Spårvagn 6"
    assert departures[0].line_background_color == "#00f0da"
    assert departures[0].line_foreground_color == "#00435c"
    assert departures[0].line_border_color == "#00435c"
    assert departures[0].direction == "Kortedala torg"
    assert departures[0].platform == "B"
    assert departures[0].cancelled is False
    assert departures[0].transport_mode == "tram"
    assert departures[0].is_wheelchair_accessible is True
    assert departures[0].delay_minutes == 3


def test_parse_departures_skips_invalid_timestamps() -> None:
    """Ignore malformed API records without losing valid departures."""
    departures = API.parse_departures(
        {
            "results": [
                {"plannedTime": "not-a-timestamp"},
                {
                    "serviceJourney": {
                        "line": {"designation": "10"},
                        "direction": "Guldheden",
                    },
                    "plannedTime": "2026-09-16T14:00:00+02:00",
                },
            ]
        }
    )

    assert len(departures) == 1
    assert departures[0].line == "10"


def test_authenticate_posts_oauth_form_credentials() -> None:
    """Send Västtrafik client credentials in the token request body."""

    class FakeResponse:
        status = 200

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, traceback):
            return False

        def raise_for_status(self) -> None:
            return None

        async def json(self) -> dict:
            return {"access_token": "token", "expires_in": 3600}

    class FakeSession:
        def __init__(self) -> None:
            self.post_kwargs = None

        def post(self, *args, **kwargs):
            self.post_kwargs = kwargs
            return FakeResponse()

    async def run_test() -> dict:
        session = FakeSession()
        client = API.VasttrafikClient(session, "my-id", "my-secret")

        await client.async_authenticate()

        assert session.post_kwargs is not None
        return session.post_kwargs

    kwargs = _run_async(run_test())

    assert kwargs == {
        "data": {
            "grant_type": "client_credentials",
            "client_id": "my-id",
            "client_secret": "my-secret",
        }
    }


def test_get_departures_follows_pagination() -> None:
    """Fetch every page returned for the one-hour departure window."""

    async def run_test() -> tuple[int, list[int]]:
        client = API.VasttrafikClient(None, "", "")
        calls: list[int] = []

        async def fake_get(
            path: str, params: dict[str, str | int | bool]
        ) -> dict:
            calls.append(int(params["offset"]))
            departure = {
                "serviceJourney": {
                    "line": {"designation": "10", "transportMode": "tram"},
                    "direction": "Guldheden",
                },
                "plannedTime": "2026-09-16T14:00:00+02:00",
                "estimatedTime": "2026-09-16T14:00:00+02:00",
                "stopPoint": {"platform": "A"},
            }
            return {
                "results": [departure],
                "links": {"next": "stop-areas/example/departures?offset=1"}
                if len(calls) == 1
                else {},
            }

        client._async_get = fake_get
        departures = await client.async_get_departures("example")
        return len(departures), calls

    departure_count, calls = _run_async(run_test())

    assert departure_count == 2
    assert calls == [0, 1]


def test_get_departures_passes_configured_options() -> None:
    """Translate stored config values into the documented API parameters."""

    async def run_test() -> dict[str, str | int | bool]:
        client = API.VasttrafikClient(None, "", "")
        captured: dict[str, str | int | bool] = {}

        async def fake_get(
            path: str, params: dict[str, str | int | bool]
        ) -> dict:
            captured.update(params)
            return {"results": []}

        client._async_get = fake_get
        await client.async_get_departures_with_options(
            "example",
            {
                "start_date_time": "2026-09-17T12:00:00+02:00",
                "platforms": "A,C",
                "time_span_in_minutes": 90,
                "max_departures_per_line_and_direction": 3,
                "api_limit": 25,
                "include_occupancy": True,
                "direction_gid": "9021014004490000",
            },
        )
        return captured

    params = _run_async(run_test())

    assert params == {
        "timeSpanInMinutes": 90,
        "maxDeparturesPerLineAndDirection": 3,
        "limit": 25,
        "offset": 0,
        "startDateTime": "2026-09-17T12:00:00+02:00",
        "platforms": "A,C",
        "directionGid": "9021014004490000",
        "includeOccupancy": True,
    }


NOW = datetime(2026, 12, 21, 20, 0, tzinfo=UTC)


def _departure(**overrides):
    values = {
        "line": "6",
        "line_name": "Spårvagn 6",
        "line_background_color": None,
        "line_foreground_color": None,
        "line_border_color": None,
        "direction": "Kortedala",
        "planned_time": NOW,
        "estimated_time": NOW,
        "platform": "A",
        "cancelled": False,
        "transport_mode": "tram",
        "is_wheelchair_accessible": None,
        "line_gid": "L6",
        "journey_gid": "J1",
        "stop_point_gid": "SP-A",
    }
    values.update(overrides)
    return API.Departure(**values)


def _situation(**overrides) -> dict:
    situation = {
        "situationNumber": "SIT-1",
        "creationTime": "2026-12-21T17:55:00Z",
        "title": "Spårarbete",
        "description": "Linje 6 kör inte.",
        "severity": "Severe",
        "startTime": "2026-12-21T18:00:00Z",
        "endTime": "2026-12-21T23:00:00Z",
        "affectedStopPoints": [],
        "affectedLines": [],
        "affectedJourneys": [],
    }
    situation.update(overrides)
    return situation


def test_parse_traffic_situations_merges_lines_and_deduplicates() -> None:
    """Collect lines from both affected lines and affected journeys."""
    situations = API.parse_traffic_situations(
        [
            _situation(
                affectedLines=[
                    {
                        "gid": "L6",
                        "designation": "6",
                        "backgroundColor": "00F0DA",
                        "textColor": "#00435c",
                        "affectedStopPointGids": ["SP-A"],
                    }
                ],
                affectedJourneys=[
                    {"gid": "J1", "line": {"gid": "L11", "designation": "11"}},
                    {"gid": "J2", "line": {"gid": "L6", "designation": "6"}},
                ],
            ),
            _situation(title="Duplicate"),
            _situation(situationNumber=None),
            _situation(
                creationTime="2026-12-21T17:56:00Z",
                title="Linje 86 är indragen",
            ),
        ]
    )

    assert len(situations) == 2
    situation, same_number = situations
    assert situation.title == "Spårarbete"
    assert same_number.title == "Linje 86 är indragen"
    assert situation.situation_number == same_number.situation_number
    assert situation.id != same_number.id
    assert situation.id.startswith("SIT-1-")
    assert situation.level == API.LEVEL_SEVERE
    assert situation.start_time == datetime(2026, 12, 21, 18, tzinfo=UTC)
    assert [line.designation for line in situation.lines] == ["6", "11"]
    assert situation.lines[0].affected_stop_point_gids == ("SP-A",)
    assert situation.lines[0].background_color == "#00F0DA"
    assert situation.lines[0].text_color == "#00435c"
    assert situation.journey_gids == ("J1", "J2")
    assert API.parse_traffic_situations({"unexpected": "object"}) == []


@pytest.mark.parametrize(
    ("severity", "level"),
    [
        ("slight", "info"),
        ("Normal", "warning"),
        ("VERY_SEVERE", "severe"),
        (None, "info"),
        ("something-new", "info"),
    ],
)
def test_severity_level(severity, level) -> None:
    """Map undocumented severities loosely, defaulting to info."""
    assert API.severity_level(severity) == level


def test_situation_is_active() -> None:
    """Only situations within their validity window are active."""
    (current,) = API.parse_traffic_situations([_situation()])
    (upcoming,) = API.parse_traffic_situations(
        [_situation(startTime="2026-12-21T21:00:00Z")]
    )
    (ended,) = API.parse_traffic_situations(
        [_situation(endTime="2026-12-21T19:00:00Z")]
    )
    (open_ended,) = API.parse_traffic_situations([_situation(endTime=None)])

    assert current.is_active(NOW)
    assert not upcoming.is_active(NOW)
    assert not ended.is_active(NOW)
    assert open_ended.is_active(NOW)


def test_line_situation_affects_matching_line_and_stop_point() -> None:
    """Line situations respect the line's affected stop points."""
    (situation,) = API.parse_traffic_situations(
        [
            _situation(
                affectedLines=[
                    {"gid": "L6", "affectedStopPointGids": ["SP-A"]}
                ]
            )
        ]
    )

    assert situation.affects(_departure())
    assert situation.affects(_departure(stop_point_gid=None))
    assert not situation.affects(_departure(stop_point_gid="SP-B"))
    assert not situation.affects(_departure(line_gid="L10"))


def test_journey_situation_only_affects_listed_journeys() -> None:
    """Journey situations do not mark every departure on the line."""
    (situation,) = API.parse_traffic_situations(
        [
            _situation(
                affectedLines=[{"gid": "L6"}],
                affectedJourneys=[{"gid": "J1", "line": {"gid": "L6"}}],
            )
        ]
    )

    assert situation.affects(_departure(journey_gid="J1"))
    assert not situation.affects(_departure(journey_gid="J2"))


def test_situation_attributes_resolve_platforms_and_sort_lines() -> None:
    """Expose lines and platforms at this stop for the card and events."""
    (situation,) = API.parse_traffic_situations(
        [
            _situation(
                affectedStopPoints=[{"gid": "SP-A"}, {"gid": "SP-OTHER"}],
                affectedLines=[
                    {"gid": "L11", "designation": "11"},
                    {
                        "gid": "L6",
                        "designation": "6",
                        "affectedStopPointGids": ["SP-C"],
                    },
                ],
            )
        ]
    )
    departures = [
        _departure(stop_point_gid="SP-A", platform="A"),
        _departure(stop_point_gid="SP-C", platform="C"),
    ]

    attributes = API.situation_attributes(
        situation, API.platforms_by_stop_point(departures)
    )

    assert attributes["lines"] == ["6", "11"]
    assert attributes["platforms"] == ["A", "C"]
    assert attributes["level"] == "severe"
    assert attributes["end"] == "2026-12-21T23:00:00+00:00"


def test_get_traffic_situations_uses_storning_api() -> None:
    """Request situations for the stop area from Störning v1."""

    async def run_test() -> tuple[str, str, list]:
        client = API.VasttrafikClient(None, "", "")
        captured: dict = {}

        async def fake_get(path, params, base_url=API.API_BASE_URL):
            captured.update(path=path, base_url=base_url)
            return [_situation()]

        client._async_get = fake_get
        situations = await client.async_get_stop_area_traffic_situations(
            "9021014004490000"
        )
        return captured["path"], captured["base_url"], situations

    path, base_url, situations = _run_async(run_test())

    assert path == "/traffic-situations/stoparea/9021014004490000"
    assert base_url == "https://ext-api.vasttrafik.se/ts/v1"
    assert [item.situation_number for item in situations] == ["SIT-1"]


def test_forbidden_response_raises_forbidden_error() -> None:
    """Report a missing API subscription separately from other errors."""

    class FakeResponse:
        status = 403

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, traceback):
            return False

    class FakeSession:
        def get(self, *args, **kwargs):
            return FakeResponse()

    async def run_test() -> None:
        client = API.VasttrafikClient(FakeSession(), "", "")
        client._access_token = "token"
        client._expires_at = float("inf")
        await client.async_get_stop_area_traffic_situations("example")

    with pytest.raises(API.VasttrafikForbiddenError):
        _run_async(run_test())
