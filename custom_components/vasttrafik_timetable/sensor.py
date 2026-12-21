"""Sensor platform for Västtrafik Timetable."""

from __future__ import annotations

from typing import Any

from homeassistant.components.sensor import (
    SensorDeviceClass,
    SensorEntity,
    SensorEntityDescription,
)
from homeassistant.const import UnitOfTime
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.update_coordinator import CoordinatorEntity
from homeassistant.util import dt as dt_util

from . import VasttrafikConfigEntry, stop_device_info
from .api import (
    Departure,
    TrafficSituation,
    platforms_by_stop_point,
    situation_attributes,
)
from .const import CONF_STOP_GID, CONF_STOP_NAME
from .coordinator import VasttrafikCoordinator


async def async_setup_entry(
    hass: HomeAssistant,
    entry: VasttrafikConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    """Set up Västtrafik sensors."""
    async_add_entities(
        [
            VasttrafikNextDepartureSensor(entry),
            VasttrafikMinutesSensor(entry),
        ]
    )


def _departure_attributes(
    departure: Departure, situations: list[TrafficSituation]
) -> dict[str, Any]:
    return {
        "line": departure.line,
        "line_name": departure.line_name,
        "line_background_color": departure.line_background_color,
        "line_foreground_color": departure.line_foreground_color,
        "line_border_color": departure.line_border_color,
        "direction": departure.direction,
        "planned_time": departure.planned_time.isoformat(),
        "estimated_time": departure.estimated_time.isoformat(),
        "platform": departure.platform,
        "delay_minutes": departure.delay_minutes,
        "cancelled": departure.cancelled,
        "transport_mode": departure.transport_mode,
        "is_wheelchair_accessible": departure.is_wheelchair_accessible,
        "situation_ids": [
            situation.id
            for situation in situations
            if situation.affects(departure)
        ],
    }


class VasttrafikSensorBase(
    CoordinatorEntity[VasttrafikCoordinator], SensorEntity
):
    """Base class for Västtrafik sensors."""

    _attr_has_entity_name = True

    def __init__(
        self,
        entry: VasttrafikConfigEntry,
        description: SensorEntityDescription,
    ) -> None:
        super().__init__(entry.runtime_data)
        self.entity_description = description
        self._stop_name = entry.data[CONF_STOP_NAME]
        stop_gid = entry.data[CONF_STOP_GID]
        self._attr_unique_id = f"{stop_gid}_{description.key}"
        self._attr_device_info = stop_device_info(entry)

    @property
    def next_departure(self) -> Departure | None:
        departures = self.coordinator.data.departures
        return departures[0] if departures else None


class VasttrafikNextDepartureSensor(VasttrafikSensorBase):
    """Timestamp and timetable for upcoming departures."""

    # Changes every refresh; keep it live-only to avoid recorder bloat.
    _unrecorded_attributes = frozenset({"departures", "situations"})

    def __init__(self, entry: VasttrafikConfigEntry) -> None:
        super().__init__(
            entry,
            SensorEntityDescription(
                key="next_departure",
                translation_key="next_departure",
                device_class=SensorDeviceClass.TIMESTAMP,
                icon="mdi:bus-clock",
            ),
        )

    @property
    def native_value(self):
        departure = self.next_departure
        return departure.estimated_time if departure else None

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        departures = self.coordinator.data.departures
        situations = self.coordinator.data.situations or []
        attributes: dict[str, Any] = {
            "stop_name": self._stop_name,
            "departures": [
                _departure_attributes(departure, situations)
                for departure in departures
            ],
        }
        if self.coordinator.include_disruptions:
            platforms = platforms_by_stop_point(departures)
            attributes["situations"] = [
                situation_attributes(situation, platforms)
                for situation in situations
            ]
        return attributes


class VasttrafikMinutesSensor(VasttrafikSensorBase):
    """Minutes until the next departure."""

    def __init__(self, entry: VasttrafikConfigEntry) -> None:
        super().__init__(
            entry,
            SensorEntityDescription(
                key="minutes_until_departure",
                translation_key="minutes_until_departure",
                native_unit_of_measurement=UnitOfTime.MINUTES,
                icon="mdi:timer-outline",
            ),
        )

    @property
    def native_value(self) -> int | None:
        departure = self.next_departure
        if departure is None:
            return None
        now = dt_util.now().astimezone(departure.estimated_time.tzinfo)
        seconds = (departure.estimated_time - now).total_seconds()
        return max(0, int(seconds // 60))
