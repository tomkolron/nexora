"""
Demo integration — simulated devices for testing without real hardware.
Add it with any credentials (the "api_key" field accepts any non-empty string).
State is in-memory so toggles work within a session.
"""
import json
import random
from plugin_base import CredentialField, IntegrationPlugin, PluginDevice

# In-memory state store: {device_id: state_string}
_state: dict[str, str] = {
    "demo-switch-1":   "ON",
    "demo-switch-2":   "OFF",
    "demo-light-1":    json.dumps({"on": True, "bri": 80, "hue": 240, "sat": 90}),
    "demo-sensor-1":   '{"temperature": 22.4, "humidity": 51}',
    "demo-cover-1":    "closed",
}

_DEVICES = [
    PluginDevice("demo-switch-1", "Living Room Plug",    "switch", "Demo Switch v1"),
    PluginDevice("demo-switch-2", "Bedroom Plug",         "switch", "Demo Switch v1"),
    PluginDevice("demo-light-1",  "Kitchen Light",        "light",  "Demo Bulb v1"),
    PluginDevice("demo-sensor-1", "Hallway Sensor",       "sensor", "Demo Sensor v1"),
    PluginDevice("demo-cover-1",  "Garage Door",          "cover",  "Demo Cover v1"),
]


class DemoPlugin(IntegrationPlugin):
    id = "demo"
    name = "Demo (no devices needed)"
    description = "Simulated devices for testing — no real hardware required"
    credentials_fields = [
        CredentialField(
            "api_key", "API Key (any value)", secret=False,
            placeholder="type anything, e.g. test123"
        ),
    ]

    async def validate(self, config):
        if not config.get("api_key", "").strip():
            raise ValueError("Enter any non-empty value for the API key")

    async def list_devices(self, config):
        # Randomise the sensor reading on each discovery so it looks live
        _state["demo-sensor-1"] = (
            f'{{"temperature": {round(21 + random.uniform(0, 3), 1)}, '
            f'"humidity": {random.randint(45, 65)}}}'
        )
        return list(_DEVICES)

    async def get_states(self, config, device_ids):
        return {did: _state.get(did, "OFF") for did in device_ids}

    async def send_command(self, config, device_id, command, params={}):
        if device_id not in _state:
            raise ValueError(f"Unknown demo device: {device_id}")

        current = _state[device_id]
        cmd = command.upper()

        # Try to parse current state as a light JSON object
        try:
            light = json.loads(current)
            is_light_json = isinstance(light, dict) and "on" in light
        except (json.JSONDecodeError, TypeError):
            light = None
            is_light_json = False

        if cmd in ("ON", "TURNON"):
            if is_light_json:
                light["on"] = True
                _state[device_id] = json.dumps(light)
            else:
                _state[device_id] = "ON"
        elif cmd in ("OFF", "TURNOFF"):
            if is_light_json:
                light["on"] = False
                _state[device_id] = json.dumps(light)
            else:
                _state[device_id] = "OFF"
        elif cmd == "TOGGLE":
            if is_light_json:
                light["on"] = not light["on"]
                _state[device_id] = json.dumps(light)
            else:
                _state[device_id] = "OFF" if current == "ON" else "ON"
        elif cmd == "BRIGHTNESS" and is_light_json:
            light["bri"] = int(params.get("value", 80))
            light["on"] = True
            _state[device_id] = json.dumps(light)
        elif cmd == "COLOR" and is_light_json:
            light["hue"] = float(params.get("hue", light.get("hue", 0)))
            light["sat"] = float(params.get("sat", light.get("sat", 100)))
            _state[device_id] = json.dumps(light)
        elif cmd == "SET" and is_light_json:
            if "on" in params:
                light["on"] = bool(params["on"])
            if "bri" in params:
                light["bri"] = int(params["bri"])
            if "hue" in params:
                light["hue"] = float(params["hue"])
            if "sat" in params:
                light["sat"] = float(params["sat"])
            _state[device_id] = json.dumps(light)
        elif cmd == "OPEN":
            _state[device_id] = "open"
        elif cmd == "CLOSE":
            _state[device_id] = "closed"
        elif cmd == "STOP":
            _state[device_id] = "partial"
        else:
            _state[device_id] = command
