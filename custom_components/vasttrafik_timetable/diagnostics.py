"""Diagnostics support for Västtrafik Timetable."""

from __future__ import annotations

from typing import Any

from homeassistant.components.diagnostics import async_redact_data
from homeassistant.core import HomeAssistant

from . import VasttrafikConfigEntry
from .const import CONF_CLIENT_ID, CONF_CLIENT_SECRET

TO_REDACT = {CONF_CLIENT_ID, CONF_CLIENT_SECRET}


async def async_get_config_entry_diagnostics(
    hass: HomeAssistant, entry: VasttrafikConfigEntry
) -> dict[str, Any]:
    """Return diagnostics for a config entry."""
    coordinator = entry.runtime_data
    data = coordinator.data
    return {
        "entry_data": async_redact_data(dict(entry.data), TO_REDACT),
        "entry_options": async_redact_data(dict(entry.options), TO_REDACT),
        "last_update_success": coordinator.last_update_success,
        "last_exception": repr(coordinator.last_exception)
        if coordinator.last_exception
        else None,
        "departures": [
            {
                "line": departure.line,
                "direction": departure.direction,
                "planned_time": departure.planned_time.isoformat(),
                "estimated_time": departure.estimated_time.isoformat(),
                "platform": departure.platform,
                "cancelled": departure.cancelled,
                "transport_mode": departure.transport_mode,
                "is_wheelchair_accessible": departure.is_wheelchair_accessible,
                "line_gid": departure.line_gid,
                "journey_gid": departure.journey_gid,
                "stop_point_gid": departure.stop_point_gid,
            }
            for departure in (data.departures if data else [])
        ],
        "include_disruptions": coordinator.include_disruptions,
        "situations": [
            {
                "id": situation.id,
                "situation_number": situation.situation_number,
                "title": situation.title,
                "severity": situation.severity,
                "level": situation.level,
                "start": situation.start_time.isoformat()
                if situation.start_time
                else None,
                "end": situation.end_time.isoformat()
                if situation.end_time
                else None,
                "line_gids": [line.gid for line in situation.lines],
                "journey_gids": list(situation.journey_gids),
                "stop_point_gids": [
                    stop.gid for stop in situation.stop_points
                ],
            }
            for situation in data.situations
        ]
        if data and data.situations is not None
        else None,
    }
