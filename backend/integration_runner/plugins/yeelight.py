"""
Yeelight / Xiaomi smart bulbs and strips via local LAN (LAN Control mode must be enabled in app).
pip install yeelight
"""
from plugin_base import CredentialField, IntegrationPlugin, PluginDevice


class YeelightPlugin(IntegrationPlugin):
    id = "yeelight"
    name = "Yeelight"
    description = "Yeelight / Mi Home LED bulbs and strips via local network"
    requires = ("yeelight",)
    credentials_fields = [
        CredentialField("host", "Device IP Address", placeholder="192.168.1.150 — enable LAN Control in Yeelight app first"),
    ]

    async def validate(self, config):
        try:
            from yeelight import Bulb
        except ImportError:
            raise ValueError("yeelight not installed: pip install yeelight")
        host = config.get("host", "")
        try:
            bulb = Bulb(host)
            bulb.get_properties()
        except Exception as e:
            raise ValueError(f"Cannot connect to Yeelight at {host}: {e}")

    async def list_devices(self, config):
        try:
            from yeelight import Bulb
        except ImportError:
            raise ValueError("yeelight not installed")
        host = config.get("host", "")
        bulb = Bulb(host)
        props = bulb.get_properties(["name", "model"])
        return [PluginDevice(
            external_id=host,
            name=props.get("name") or f"Yeelight @ {host}",
            device_type="light",
            model=props.get("model", "yeelight"),
        )]

    async def get_states(self, config, device_ids):
        try:
            from yeelight import Bulb
        except ImportError:
            return {}
        states = {}
        for did in device_ids:
            try:
                bulb = Bulb(did)
                props = bulb.get_properties(["power"])
                states[did] = "ON" if props.get("power") == "on" else "OFF"
            except Exception:
                pass
        return states

    async def send_command(self, config, device_id, command, params={}):
        try:
            from yeelight import Bulb
        except ImportError:
            raise ValueError("yeelight not installed")
        bulb = Bulb(device_id)
        if command.upper() == "ON":
            bulb.turn_on()
        elif command.upper() == "OFF":
            bulb.turn_off()
        elif command.upper() == "TOGGLE":
            bulb.toggle()
