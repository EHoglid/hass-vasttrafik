"""Tests for disruption handling in the Västtrafik coordinator."""

import sys

import pytest

if sys.platform == "win32":
    pytest.skip(
        "Home Assistant test harness is unavailable on Windows",
        allow_module_level=True,
    )

from pytest_homeassistant_custom_component.common import (  # noqa: E402
    MockConfigEntry,
    async_capture_events,
)

from custom_components.vasttrafik_timetable.api import (  # noqa: E402
    VasttrafikApiError,
    VasttrafikForbiddenError,
    parse_traffic_situations,
)
from custom_components.vasttrafik_timetable.const import (  # noqa: E402
    CONF_INCLUDE_DISRUPTIONS,
    DOMAIN,
    EVENT_DISRUPTION_ENDED,
    EVENT_DISRUPTION_STARTED,
)
from custom_components.vasttrafik_timetable.coordinator import (  # noqa: E402
    VasttrafikCoordinator,
)


def _situations(*numbers: str):
    return parse_traffic_situations(
        [
            {
                "situationNumber": number,
                "title": f"Störning {number}",
                "severity": "normal",
                "startTime": "2020-01-01T00:00:00Z",
                "endTime": None,
                "affectedLines": [{"gid": "L6", "designation": "6"}],
            }
            for number in numbers
        ]
    )


class FakeClient:
    """Return queued disruption results."""

    def __init__(self) -> None:
        self.results: list = []
        self.situation_calls = 0

    async def async_get_departures_with_options(self, stop_gid, options):
        return []

    async def async_get_stop_area_traffic_situations(self, stop_gid):
        self.situation_calls += 1
        result = self.results.pop(0)
        if isinstance(result, Exception):
            raise result
        return result


def _coordinator(hass, client, **data):
    entry = MockConfigEntry(
        domain=DOMAIN,
        data={
            "client_id": "id",
            "client_secret": "secret",
            "stop_gid": "9021014004490000",
            "stop_name": "Lindholmen",
            **data,
        },
    )
    entry.add_to_hass(hass)
    return VasttrafikCoordinator(hass, entry, client)


async def _update(hass, coordinator, *, force: bool = True):
    if force:
        coordinator._next_situations_fetch = 0.0
    data = await coordinator._async_update_data()
    await hass.async_block_till_done()
    return data


async def test_disruption_events_fire_on_changes_only(hass) -> None:
    """Seed on the first result, then fire started and ended events."""
    client = FakeClient()
    client.results = [
        _situations("A"),
        _situations("A", "B"),
        _situations("B"),
    ]
    coordinator = _coordinator(hass, client)
    started = async_capture_events(hass, EVENT_DISRUPTION_STARTED)
    ended = async_capture_events(hass, EVENT_DISRUPTION_ENDED)

    data = await _update(hass, coordinator)
    assert [item.situation_number for item in data.situations] == ["A"]
    assert started == [] and ended == []

    await _update(hass, coordinator)
    assert [event.data["situation_number"] for event in started] == ["B"]
    assert started[0].data["stop_name"] == "Lindholmen"
    assert started[0].data["lines"] == ["6"]
    assert started[0].data["level"] == "warning"

    await _update(hass, coordinator)
    assert [event.data["situation_number"] for event in ended] == ["A"]

    # Between disruption polls the cached result is reused.
    data = await _update(hass, coordinator, force=False)
    assert client.situation_calls == 3
    assert [item.situation_number for item in data.situations] == ["B"]


async def test_disruption_errors_do_not_break_departures(hass) -> None:
    """Keep the cache on transient errors; go unavailable when forbidden."""
    client = FakeClient()
    client.results = [
        _situations("A"),
        VasttrafikApiError("timeout"),
        VasttrafikForbiddenError("no subscription"),
        _situations("A", "B"),
    ]
    coordinator = _coordinator(hass, client)
    started = async_capture_events(hass, EVENT_DISRUPTION_STARTED)

    await _update(hass, coordinator)
    data = await _update(hass, coordinator)
    assert [item.situation_number for item in data.situations] == ["A"]

    data = await _update(hass, coordinator)
    assert data.departures == []
    assert data.situations is None

    # Access restored: re-seed instead of announcing everything again.
    data = await _update(hass, coordinator)
    assert len(data.situations) == 2
    assert started == []


async def test_disruptions_can_be_disabled(hass) -> None:
    """Skip Störning v1 entirely when the option is off."""
    client = FakeClient()
    coordinator = _coordinator(
        hass, client, **{CONF_INCLUDE_DISRUPTIONS: False}
    )

    data = await _update(hass, coordinator)

    assert data.situations is None
    assert client.situation_calls == 0
