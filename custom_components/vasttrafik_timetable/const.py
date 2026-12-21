"""Constants for the Västtrafik Timetable integration."""

from datetime import timedelta

DOMAIN = "vasttrafik_timetable"
PLATFORMS = ["binary_sensor", "sensor"]

CONF_CLIENT_ID = "client_id"
CONF_CLIENT_SECRET = "client_secret"
CONF_STOP_GID = "stop_gid"
CONF_STOP_NAME = "stop_name"
CONF_START_DATE_TIME = "start_date_time"
CONF_PLATFORMS = "platforms"
CONF_TIME_SPAN = "time_span_in_minutes"
CONF_MAX_DEPARTURES_PER_LINE = "max_departures_per_line_and_direction"
CONF_API_LIMIT = "api_limit"
CONF_INCLUDE_OCCUPANCY = "include_occupancy"
CONF_DIRECTION_GID = "direction_gid"
CONF_INCLUDE_DISRUPTIONS = "include_disruptions"

DEFAULT_TIME_SPAN = 60
DEFAULT_MAX_DEPARTURES_PER_LINE = 2
DEFAULT_API_LIMIT = 10
DEFAULT_INCLUDE_DISRUPTIONS = True

UPDATE_INTERVAL = timedelta(minutes=1)
DISRUPTION_UPDATE_INTERVAL = timedelta(minutes=5)
# Drop cached disruptions if Störning v1 keeps failing for this long.
DISRUPTION_MAX_AGE = timedelta(minutes=30)

EVENT_DISRUPTION_STARTED = f"{DOMAIN}_disruption_started"
EVENT_DISRUPTION_ENDED = f"{DOMAIN}_disruption_ended"
