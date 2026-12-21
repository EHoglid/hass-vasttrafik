"""Binary sensor platform for Västtrafik traffic disruptions."""

from __future__ import annotations

from typing import Any

from homeassistant.components.binary_sensor import (
    BinarySensorDeviceClass,
    BinarySensorEntity,
)
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from . import VasttrafikConfigEntry, stop_device_info
from .api import (
    LEVEL_RANK,
    platforms_by_stop_point,
    situation_attributes,
    sorted_line_designations,
)
from .const import CONF_STOP_GID
from .coordinator import VasttrafikCoordinator


async def async_setup_entry(
    hass: HomeAssistant,
    entry: VasttrafikConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    """Set up the Västtrafik disruption binary sensor."""
    if entry.runtime_data.include_disruptions:
        async_add_entities([VasttrafikDisruptionBinarySensor(entry)])


class VasttrafikDisruptionBinarySensor(
    CoordinatorEntity[VasttrafikCoordinator], BinarySensorEntity
):
    """On while Västtrafik reports an active disruption at the stop."""

    _attr_has_entity_name = True
    _attr_translation_key = "disruption"
    _attr_device_class = BinarySensorDeviceClass.PROBLEM
    # Descriptions can be long; keep the full list out of the recorder.
    _unrecorded_attributes = frozenset({"situations"})

    def __init__(self, entry: VasttrafikConfigEntry) -> None:
        super().__init__(entry.runtime_data)
        self._attr_unique_id = f"{entry.data[CONF_STOP_GID]}_disruption"
        self._attr_device_info = stop_device_info(entry)

    @property
    def available(self) -> bool:
        return (
            super().available
            and self.coordinator.data is not None
            and self.coordinator.data.situations is not None
        )

    @property
    def is_on(self) -> bool | None:
        situations = self.coordinator.data.situations
        return None if situations is None else bool(situations)

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        situations = self.coordinator.data.situations or []
        platforms = platforms_by_stop_point(self.coordinator.data.departures)
        levels = [situation.level for situation in situations]
        return {
            "count": len(situations),
            "max_severity": max(levels, key=LEVEL_RANK.__getitem__)
            if levels
            else None,
            "affected_lines": sorted_line_designations(situations),
            "situations": [
                situation_attributes(situation, platforms)
                for situation in situations
            ],
        }
