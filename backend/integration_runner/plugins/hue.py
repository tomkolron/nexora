"""
Philips Hue — connects to a local Hue Bridge.
pip install aiohue
"""
import json

from bridge_client import make_http_client
from plugin_base import CredentialField, IntegrationPlugin, PluginDevice

_TYPE_MAP = {
    "On/Off light": "light",
    "On/Off plug-in unit": "switch",
    "Dimmable light": "light",
    "Color light": "light",
    "Extended color light": "light",
    "Color temperature light": "light",
}


class PhilipsHuePlugin(IntegrationPlugin):
    id = "hue"
    name = "Philips Hue"
    description = "Philips Hue lights and switches via local Hue Bridge"
    credentials_fields = [
        CredentialField("bridge_ip", "Bridge IP Address", placeholder="192.168.1.2 — find in Hue app → Settings → My Hue system"),
        CredentialField("username", "API Username (token)", secret=True, placeholder="Press bridge button then POST /api to get token, or see HA hue docs"),
    ]

    def _base(self, config):
        return f"http://{config['bridge_ip']}/api/{config['username']}"

    async def validate(self, config):
        async with make_http_client(config) as c:
            r = await c.get(f"{self._base(config)}/config", timeout=5.0)
            if r.status_code != 200:
                raise ValueError("Cannot reach Hue bridge — check IP and username")
            data = r.json()
            if isinstance(data, list) and data and "error" in data[0]:
                raise ValueError(f"Hue auth error: {data[0]['error']['description']}")

    async def list_devices(self, config):
        async with make_http_client(config) as c:
            r = await c.get(f"{self._base(config)}/lights", timeout=5.0)
            r.raise_for_status()
        lights = r.json()
        out = []
        for lid, light in lights.items():
            dtype = _TYPE_MAP.get(light.get("type", ""), "light")
            out.append(PluginDevice(
                external_id=lid,
                name=light.get("name", lid),
                device_type=dtype,
                model=light.get("modelid", ""),
            ))
        return out

    async def get_states(self, config, device_ids):
        async with make_http_client(config) as c:
            r = await c.get(f"{self._base(config)}/lights", timeout=5.0)
            if r.status_code != 200:
                return {}
        lights = r.json()
        id_set = set(device_ids)
        states = {}
        for lid, light in lights.items():
            if lid not in id_set:
                continue
            s = light.get("state", {})
            is_on = bool(s.get("on", False))
            light_type = light.get("type", "")
            if light_type in ("Color light", "Extended color light"):
                bri = round(s.get("bri", 254) / 254 * 100)
                hue = round(s.get("hue", 0) / 65535 * 360)
                sat = round(s.get("sat", 254) / 254 * 100)
                states[lid] = json.dumps({"on": is_on, "bri": bri, "hue": hue, "sat": sat})
            elif "Dimmable" in light_type:
                bri = round(s.get("bri", 254) / 254 * 100)
                states[lid] = json.dumps({"on": is_on, "bri": bri})
            else:
                states[lid] = "ON" if is_on else "OFF"
        return states

    async def send_command(self, config, device_id, command, params={}):
        cmd = command.upper()
        payload: dict
        if cmd == "ON":
            payload = {"on": True}
        elif cmd == "OFF":
            payload = {"on": False}
        elif cmd == "BRIGHTNESS":
            payload = {"bri": int(float(params.get("value", 100)) / 100 * 254), "on": True}
        elif cmd == "COLOR":
            payload = {
                "hue": int(float(params.get("hue", 0)) / 360 * 65535),
                "sat": int(float(params.get("sat", 100)) / 100 * 254),
            }
        elif cmd == "SET":
            payload = {"on": bool(params.get("on", True))}
            if "bri" in params:
                payload["bri"] = int(float(params["bri"]) / 100 * 254)
            if "hue" in params:
                payload["hue"] = int(float(params["hue"]) / 360 * 65535)
            if "sat" in params:
                payload["sat"] = int(float(params["sat"]) / 100 * 254)
        else:
            raise ValueError(f"Unknown command: {command}")
        async with make_http_client(config) as c:
            r = await c.put(
                f"{self._base(config)}/lights/{device_id}/state",
                json=payload,
                timeout=5.0,
            )
            if r.status_code != 200:
                raise ValueError(f"Hue command failed: {r.text}")
