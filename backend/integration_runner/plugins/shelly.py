"""
Shelly smart plugs, relays, dimmers, and RGBW controllers.
Uses the local HTTP API. If the Nexora backend runs on a VPS (not on the same LAN),
set "bridge_device_id" to the ID of an ESP32 device on the home network that has
bridge mode enabled (dev.enableBridge()). Leave blank if running locally.
"""
import httpx

from bridge_client import make_http_client
from plugin_base import CredentialField, IntegrationPlugin, PluginDevice


class ShellyPlugin(IntegrationPlugin):
    id = "shelly"
    name = "Shelly"
    description = "Shelly smart plugs and relays via local HTTP"
    credentials_fields = [
        CredentialField("host", "Device IP Address", placeholder="192.168.1.100"),
        CredentialField("username", "Username (optional)", placeholder="admin", required=False),
        CredentialField("password", "Password (optional)", secret=True, placeholder="", required=False),
        CredentialField(
            "bridge_device_id",
            "LAN Bridge Device ID (optional)",
            placeholder="Leave blank if backend is on the same LAN",
            required=False,
        ),
    ]

    def _auth(self, config):
        u, p = config.get("username", ""), config.get("password", "")
        return (u, p) if u else None

    async def validate(self, config):
        host = config.get("host", "")
        async with make_http_client(config) as c:
            try:
                r = await c.get(f"http://{host}/shelly", auth=self._auth(config), timeout=5.0)
                if r.status_code != 200:
                    raise ValueError(f"Shelly at {host} returned {r.status_code}")
            except (httpx.ConnectError, ConnectionError):
                raise ValueError(f"Cannot reach {host} — check IP address or bridge device ID")
            except (httpx.TimeoutException, TimeoutError) as e:
                raise ValueError(f"Timeout connecting to {host}: {e}")

    async def list_devices(self, config):
        host = config.get("host", "")
        async with make_http_client(config) as c:
            r = await c.get(f"http://{host}/shelly", auth=self._auth(config), timeout=5.0)
            r.raise_for_status()
            info = r.json()
        return [PluginDevice(
            external_id=f"{host}:relay0",
            name=info.get("name") or info.get("type", "Shelly Device"),
            device_type="switch",
            model=info.get("type", "Shelly"),
        )]

    async def get_states(self, config, device_ids):
        host = config.get("host", "").split(":")[0]
        async with make_http_client(config) as c:
            r = await c.get(f"http://{host}/relay/0", auth=self._auth(config), timeout=5.0)
            if r.status_code == 200:
                ison = r.json().get("ison", False)
                return {f"{host}:relay0": "ON" if ison else "OFF"}
        return {}

    async def send_command(self, config, device_id, command, params={}):
        host = device_id.split(":")[0]
        turn = "on" if command.upper() == "ON" else "off"
        async with make_http_client(config) as c:
            r = await c.get(
                f"http://{host}/relay/0",
                params={"turn": turn},
                auth=self._auth(config),
                timeout=5.0,
            )
            if r.status_code != 200:
                raise ValueError(f"Shelly command failed: {r.text}")
