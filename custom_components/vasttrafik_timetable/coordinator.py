"""Data coordinator for Västtrafik departures and disruptions."""

from __future__ import annotations

import logging
import time
from dataclasses import dataclass

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ConfigEntryAuthFailed
from homeassistant.helpers.update_coordinator import (
    DataUpdateCoordinator,
    UpdateFailed,
)
from homeassistant.util import dt as dt_util

from .api import (
    Departure,
    TrafficSituation,
    VasttrafikApiError,
    VasttrafikAuthenticationError,
    VasttrafikClient,
    VasttrafikForbiddenError,
    platforms_by_stop_point,
    situation_attributes,
)
from .const import (
    CONF_INCLUDE_DISRUPTIONS,
    CONF_STOP_GID,
    CONF_STOP_NAME,
    DEFAULT_INCLUDE_DISRUPTIONS,
    DISRUPTION_MAX_AGE,
    DISRUPTION_UPDATE_INTERVAL,
    EVENT_DISRUPTION_ENDED,
    EVENT_DISRUPTION_STARTED,
    UPDATE_INTERVAL,
)

_LOGGER = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class VasttrafikData:
    """Departures and active traffic situations for one stop area."""

    departures: list[Departure]
    # None when disruptions are disabled or could not be fetched.
    situations: list[TrafficSituation] | None


class VasttrafikCoordinator(DataUpdateCoordinator[VasttrafikData]):
    """Poll one Västtrafik stop area."""

    def __init__(
        self,
        hass: HomeAssistant,
        entry: ConfigEntry[VasttrafikCoordinator],
        client: VasttrafikClient,
    ) -> None:
        super().__init__(
            hass,
            _LOGGER,
            config_entry=entry,
            name=f"Västtrafik {entry.data[CONF_STOP_GID]}",
            update_interval=UPDATE_INTERVAL,
        )
        self._entry = entry
        self._client = client
        self._stop_gid = entry.data[CONF_STOP_GID]
        self._stop_name = entry.data.get(CONF_STOP_NAME, self._stop_gid)
        self.include_disruptions = bool(
            {**entry.data, **entry.options}.get(
                CONF_INCLUDE_DISRUPTIONS, DEFAULT_INCLUDE_DISRUPTIONS
            )
        )
        self._situations: list[TrafficSituation] | None = None
        self._situations_fetched_at: float | None = None
        self._next_situations_fetch = 0.0
        self._situations_error_logged = False
        self._active_situations: dict[str, TrafficSituation] | None = None

    async def _async_update_data(self) -> VasttrafikData:
        try:
            options = {**self._entry.data, **self._entry.options}
            departures = await self._client.async_get_departures_with_options(
                self._stop_gid, options
            )
        except VasttrafikAuthenticationError as err:
            _LOGGER.warning(
                "Västtrafik credentials for stop %s were rejected",
                self._stop_gid,
            )
            raise ConfigEntryAuthFailed(
                "Västtrafik credentials were rejected"
            ) from err
        except VasttrafikApiError as err:
            _LOGGER.warning(
                "Error updating departures for stop %s: %s",
                self._stop_gid,
                err,
            )
            raise UpdateFailed(
                f"Error communicating with Västtrafik: {err}"
            ) from err

        sorted_departures = sorted(
            departures, key=lambda item: item.estimated_time
        )
        _LOGGER.debug(
            "Fetched %d departures for stop %s",
            len(sorted_departures),
            self._stop_gid,
        )

        if self.include_disruptions:
            await self._async_refresh_situations()
        active = self._current_active_situations()
        self._fire_situation_events(active, sorted_departures)
        return VasttrafikData(
            departures=sorted_departures,
            situations=list(active.values()) if active is not None else None,
        )

    async def _async_refresh_situations(self) -> None:
        """Fetch Störning v1 situations at most every few minutes."""
        now = time.monotonic()
        if now < self._next_situations_fetch:
            return

        # Transient errors retry on the next departure poll; success and
        # missing API access wait for the full disruption interval.
        self._next_situations_fetch = (
            now + DISRUPTION_UPDATE_INTERVAL.total_seconds()
        )
        try:
            situations = (
                await self._client.async_get_stop_area_traffic_situations(
                    self._stop_gid
                )
            )
        except VasttrafikForbiddenError:
            if not self._situations_error_logged:
                _LOGGER.warning(
                    "Västtrafik denied access to traffic disruptions for "
                    "stop %s. Subscribe your application to the Störning "
                    "v1 API at developer.vasttrafik.se, or turn off "
                    "disruptions in the integration options",
                    self._stop_gid,
                )
                self._situations_error_logged = True
            self._situations = None
            return
        except VasttrafikApiError as err:
            if not self._situations_error_logged:
                _LOGGER.warning(
                    "Could not fetch traffic disruptions for stop %s: %s",
                    self._stop_gid,
                    err,
                )
                self._situations_error_logged = True
            self._next_situations_fetch = now
            # Keep the last result for a while so a brief outage does not
            # flip the disruption sensor and re-trigger automations.
            if (
                self._situations_fetched_at is None
                or now - self._situations_fetched_at
                > DISRUPTION_MAX_AGE.total_seconds()
            ):
                self._situations = None
            return

        if self._situations_error_logged:
            _LOGGER.info(
                "Traffic disruptions for stop %s are available again",
                self._stop_gid,
            )
        self._situations_error_logged = False
        self._situations = situations
        self._situations_fetched_at = now
        _LOGGER.debug(
            "Fetched %d traffic situations for stop %s",
            len(situations),
            self._stop_gid,
        )

    def _current_active_situations(
        self,
    ) -> dict[str, TrafficSituation] | None:
        if self._situations is None:
            return None
        now = dt_util.utcnow()
        return {
            situation.id: situation
            for situation in self._situations
            if situation.is_active(now)
        }

    def _fire_situation_events(
        self,
        active: dict[str, TrafficSituation] | None,
        departures: list[Departure],
    ) -> None:
        """Fire started/ended events by comparing with the previous poll."""
        previous = self._active_situations
        self._active_situations = active
        # The first result after startup (or after an outage) only seeds the
        # known situations, so a restart does not re-announce everything.
        if previous is None or active is None:
            return

        platforms = platforms_by_stop_point(departures)
        started = active.keys() - previous.keys()
        ended = previous.keys() - active.keys()
        changes = (
            (EVENT_DISRUPTION_STARTED, started, active),
            (EVENT_DISRUPTION_ENDED, ended, previous),
        )
        for event_type, ids, source in changes:
            for situation_id in sorted(ids):
                attributes = situation_attributes(
                    source[situation_id], platforms
                )
                self.hass.bus.async_fire(
                    event_type,
                    {
                        "entry_id": self._entry.entry_id,
                        "stop_gid": self._stop_gid,
                        "stop_name": self._stop_name,
                        **attributes,
                    },
                )
