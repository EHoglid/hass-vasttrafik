# Västtrafik Departure Board for Home Assistant

[![CI](https://github.com/EHoglid/hass-vasttrafik/actions/workflows/ci.yml/badge.svg)](https://github.com/EHoglid/hass-vasttrafik/actions/workflows/ci.yml)
[![HACS validation](https://github.com/EHoglid/hass-vasttrafik/actions/workflows/validate.yaml/badge.svg)](https://github.com/EHoglid/hass-vasttrafik/actions/workflows/validate.yaml)
[![GitHub Pages](https://github.com/EHoglid/hass-vasttrafik/actions/workflows/pages.yml/badge.svg)](https://github.com/EHoglid/hass-vasttrafik/actions/workflows/pages.yml)
[![GitHub release](https://img.shields.io/github/v/release/EHoglid/hass-vasttrafik?sort=semver)](https://github.com/EHoglid/hass-vasttrafik/releases)
[![Downloads](https://img.shields.io/github/downloads/EHoglid/hass-vasttrafik/total)](https://github.com/EHoglid/hass-vasttrafik/releases)
[![GitHub issues](https://img.shields.io/github/issues/EHoglid/hass-vasttrafik)](https://github.com/EHoglid/hass-vasttrafik/issues)
[![Project page](https://img.shields.io/badge/Project_page-GitHub_Pages-006b76)](https://ehoglid.github.io/hass-vasttrafik/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://github.com/EHoglid/hass-vasttrafik/blob/master/LICENSE)

A custom Home Assistant integration that shows live bus, tram, train, and ferry
departures from selected Västtrafik stop areas. It uses the Journey Planner API v4,
fetches the configured time window with pagination, and refreshes once per
minute.

<p align="center">
  <img src="https://raw.githubusercontent.com/EHoglid/hass-vasttrafik/master/docs/images/card.png" alt="Västtrafik departure board card showing departures with line colors, next and then times, platforms, disruption icons and a footer with the most severe disruption" width="500">
</p>

The Västtrafik name and logo are trademarks of Västtrafik and are used only to
identify the service. They are not covered by this repository's MIT license.

## Install

### Home Assistant Marketplace (Former HACS)

1. Open **Marketplace** in Home Assistant.
2. Search for **Västtrafik Departure Board**, download it, and restart Home
  Assistant.

### Marketplace custom repository

If you can't find the integration in the default Marketplace catalog, add custom
repository to Marketplace:

1. Open **Marketplace** in Home Assistant.
2. Open **Integrations** and select the three-dot menu.
3. Choose **Custom repositories**.
4. Enter `EHoglid/hass-vasttrafik`.
5. Select **Integration** as the repository type and click **Add**.
6. Search for **Västtrafik Departure Board**, download it, and restart Home
  Assistant.

### Manual installation

1. Copy `custom_components/vasttrafik_timetable` into the
   `custom_components` directory in your Home Assistant configuration.
2. Restart Home Assistant.
3. Open **Settings > Devices & services > Add integration** and search for
  **Västtrafik Departure Board**.

## Configuration

1. Create an account at <https://developer.vasttrafik.se/>.
2. Create an application and subscribe it to **Planera Resa v4**.
3. Add **Västtrafik Departure Board** in Home Assistant and enter your
  application's client ID and client secret when prompted.
4. Search for a stop, select a result, and configure its departure query.

To show traffic disruptions, also subscribe the application to **Störning v1**.
Without that subscription, departures still work, but the disruption binary
sensor stays unavailable and a single warning is logged.

When adding another stop, the integration reuses the credentials from the
existing Västtrafik entry. You only need to search for and select the new stop.

The stop configuration supports:

- Start date and time in RFC 3339 format
- Platform filtering with comma-separated platform names
- Time span from 0 to 1,440 minutes (default: 60)
- Maximum departures per line and direction (default: 2)
- API page size (default: 10)
- Optional occupancy data
- Optional filtering by direction stop-area GID
- Traffic disruptions from Störning v1 (default: on)

All API pages in the selected time window are fetched automatically.

## Entities

Each stop creates:

- **Next departure**: timestamp of the next departure. Its `departures`
  attribute contains all fetched departures with line, direction, platform,
  planned/estimated times, delay, cancellation state, transport mode, and
  line presentation data. Each departure includes `line` (the number),
  `line_name`, `line_background_color`, `line_foreground_color`, and
  `line_border_color` from the stop-area departures response.
- **Minutes until departure**: whole minutes until the next departure.
- **Disruption** (binary sensor, only when disruptions are enabled): `on`
  while the stop area has at least one active traffic situation. Attributes:
  `count`, `max_severity` (`info`, `warning`, or `severe`), `affected_lines`,
  and `situations` (title, description, severity, level, start, end, lines,
  and platforms for each situation).

Disruptions are fetched from the Störning v1 stop-area endpoint every five
minutes. Disrupted departures get `situation_ids` in the `departures`
attribute, and the next departure sensor also gets the `situations` attribute.
Each situation has a unique `id`; Västtrafik can reuse the same
`situation_number` for several situations, for example one per affected line.

The `departures` and `situations` attributes are available live but are not
stored in the recorder history, since they can be large and change often.

The sensors' state history is of little use, since it changes every minute.
To keep these sensors out of history and the activity log entirely, add this
to `configuration.yaml`:

```yaml
recorder:
  exclude:
    entity_globs:
      - sensor.*_next_departure
      - sensor.*_minutes_until_departure
```

### Disruption automations

Use the binary sensor to react to any disruption at a stop:

```yaml
triggers:
  - trigger: state
    entity_id: binary_sensor.lindholmen_goteborg_disruption
    to: "on"
actions:
  - action: notify.mobile_app_phone
    data:
      message: >
        {{ state_attr(trigger.entity_id, 'count') }} disruption(s) at Lindholmen
```

For each new or resolved situation, the integration also fires
`vasttrafik_timetable_disruption_started` and
`vasttrafik_timetable_disruption_ended` events. The event data contains
`entry_id`, `stop_gid`, `stop_name`, `id`, `situation_number`, `title`,
`description`, `severity`, `level`, `start`, `end`, `lines`, `line_details`,
and `platforms`. Situations that are already active when Home Assistant
starts don't fire a started event. For example, to be notified only for line
16:

```yaml
triggers:
  - trigger: event
    event_type: vasttrafik_timetable_disruption_started
conditions:
  - condition: template
    value_template: "{{ '16' in trigger.event.data.lines }}"
actions:
  - action: notify.mobile_app_phone
    data:
      title: "{{ trigger.event.data.title }}"
      message: "{{ trigger.event.data.description }}"
```

## Dashboard card

The integration includes a colored **Västtrafik departure board** Lovelace card. The
integration registers its JavaScript resource automatically. After restarting
Home Assistant, add it from **Edit dashboard > Add card**. Remove any manually
added Västtrafik card resource under **Settings > Dashboards > Resources**;
the integration registers its resource automatically.

Add a Manual card with:

```yaml
type: custom:vasttrafik-timetable-card
entity: sensor.lindholmspiren_goteborg_next_departure
title: Lindholmen
size: xs
lines: "10, 12, 19, 21, X1"
show_departure_after: true
page_seconds: 5
```

The card groups departures by line and destination, shows the closest two
departures as **Next** and **Then**, and displays line colors, transport icons,
platforms, and estimated times. It uses the language set in Home Assistant for its
labels.

Card settings:

- `title`: optional custom card title. If omitted, the card uses the selected
  entity's custom name if set, otherwise the stop name.
- `size`: `xs`, `s`, `m`, `l`, or `xl`. These use approximately `0.75`, `1`,
  `1.25`, `1.5`, and `1.5` Home Assistant grid rows per departure respectively.
  Legacy values `small`, `medium`, and `large` remain supported as aliases for
  `s`, `m`, and `l`.
- `lines`: optional comma-separated line filter. It matches line numbers and
  names such as `10, 12, Buss 19`. Leave empty to show all lines.
- `show_departure_after`: `true` or `false`, default `true`. When false, the
  `Then/Därefter` column is hidden entirely.
- `show_disruptions`: `true` or `false`, default `true`. Shows a warning chip
  next to the stop name and an icon on disrupted departures. Tap either to
  open the disruption details. The chip respects the `lines` and `platforms`
  filters.
- `disruption_display`: `header` (default) or `footer`. With `footer`, the
  header chip is replaced by a light footer below the departures and page
  dots. The footer shows the severity icon, the affected line badges and the
  title of one message at a time, sorted by severity and rotating every
  `page_seconds` with a vertical indicator on the left. Tap the footer to open
  the details of all disruptions. In the visual editor, open **Departures** and
  expand **Show disruptions** with the arrow next to its switch to choose this
  option.
- `page_seconds`: page rotation interval from 1 to 60 seconds (default: 5).
- `tap_action`, `hold_action`, `double_tap_action`: standard Home Assistant
  [card actions](https://www.home-assistant.io/dashboards/actions/), such as
  `more-info`, `navigate`, `url`, `perform-action`, or `none`. They can also be
  set from the visual card editor. By default, tapping opens the entity's
  more-info dialog and hold/double-tap do nothing.

```yaml
tap_action:
  action: more-info
hold_action:
  action: navigate
  navigation_path: /dashboard-travel/departures
double_tap_action:
  action: none
```

### Disruptions on the card

With `disruption_display: header`, a chip next to the stop name shows the
number of disruptions in the most severe colour. With `footer`, the messages
rotate below the departures instead (see the screenshot at the top). Either way,
tapping opens a dialog with the details of each disruption.

<p align="center">
  <img src="https://raw.githubusercontent.com/EHoglid/hass-vasttrafik/master/docs/images/card-header-mode.png" alt="Card in header mode with a disruption count chip next to the stop name and icons on affected departures" width="380">
  <img src="https://raw.githubusercontent.com/EHoglid/hass-vasttrafik/master/docs/images/disruption-dialog.png" alt="Disruption dialog listing each disruption with severity, validity, affected lines, description and platforms" width="300">
</p>

### Visual editor

All settings are also available in the visual card editor. They're grouped into
collapsible **Departures**, **Appearance**, and **Interactions** sections, with a
live preview next to them.

<p align="center">
  <img src="https://raw.githubusercontent.com/EHoglid/hass-vasttrafik/master/docs/images/editor-overview.png" alt="Card editor with Departures, Appearance and Interactions sections next to a live preview" width="800">
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/EHoglid/hass-vasttrafik/master/docs/images/editor-departures.png" alt="Departures section with line and platform filters, switches for the Then column, wheelchair icon and disruptions, and the expanded Show disruptions as option" width="380">
  <img src="https://raw.githubusercontent.com/EHoglid/hass-vasttrafik/master/docs/images/editor-interactions.png" alt="Interactions section with tap, hold and double tap behavior pickers" width="380">
</p>

The card automatically rotates through additional pages and shows the current
page, progress bar, and page indicators. The JavaScript card only requires a
browser refresh after changes; restart Home Assistant after changing Python
integration files.

## Markdown alternative

The following Markdown card is a text-only alternative. Replace the entity ID
with the one Home Assistant creates for your stop.

```yaml
type: markdown
content: |
  ## Departures
  {% set rows = state_attr('sensor.brunnsparken_next_departure', 'departures') or [] %}
  {% for row in rows[:8] %}
  **{{ row.line }}** toward {{ row.direction }} — {{ as_timestamp(row.estimated_time) | timestamp_custom('%H:%M') }}{% if row.platform %}, platform {{ row.platform }}{% endif %}
  {% else %}
  No upcoming departures.
  {% endfor %}
```

## Development

Create a local test environment (Python 3.14.2 or newer) with:

```bash
python -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip
python -m pip install -r requirements_test.txt
```

On Windows PowerShell, activate it with:

```powershell
.\.venv\Scripts\Activate.ps1
```

Run linting, tests, and the frontend syntax check with:

```bash
ruff check .
python -m pytest
node --check custom_components/vasttrafik_timetable/www/vasttrafik-timetable-card.js
```

On Windows, the pure API tests can be run with Home Assistant's optional test
plugin autoload disabled because Home Assistant currently imports the Unix-only
`fcntl` module:

```powershell
$env:PYTEST_DISABLE_PLUGIN_AUTOLOAD = "1"
python -m pytest
Remove-Item Env:PYTEST_DISABLE_PLUGIN_AUTOLOAD
```

GitHub Actions runs the full Home Assistant test setup on Ubuntu.

## Releasing

In GitHub, open **Actions > Release > Run workflow**, select `master`, and
choose **Patch**, **Minor**, or **Major**. The workflow bumps the latest
`vX.Y.Z` tag, writes that version into `manifest.json` inside the release
archive, and creates the tag and GitHub release.

Git tags are the source of truth for the version. `manifest.json` in the
repository intentionally keeps the placeholder version `0.0.0` and is never
committed by the release workflow, so no extra credentials or branch
protection bypass are needed.