import httpx

from plugin_base import CredentialField, IntegrationPlugin, PluginDevice

API = "https://api.lifx.com/v1"


class LIFXPlugin(IntegrationPlugin):
    id = "lifx"
    name = "LIFX"
    description = "LIFX smart bulbs and light strips via cloud API — no hub required"
    credentials_fields = [
        CredentialField(
            "token", "API Token", secret=True,
            placeholder="Generate at cloud.lifx.com → Settings → Generate Token"
        ),
    ]

    def _h(self, config):
        return {"Authorization": f"Bearer {config['token']}"}

    async def validate(self, config):
        async with httpx.AsyncClient() as c:
            r = await c.get(f"{API}/lights/all", headers=self._h(config))
            if r.status_code == 401:
                raise ValueError("Invalid LIFX token — generate one at cloud.lifx.com")

    async def list_devices(self, config):
        async with httpx.AsyncClient() as c:
            r = await c.get(f"{API}/lights/all", headers=self._h(config))
            r.raise_for_status()
        return [
            PluginDevice(
                external_id=d["id"],
                name=d.get("label", d["id"]),
                device_type="light",
                model=d.get("product", {}).get("name", "LIFX"),
            )
            for d in r.json()
        ]

    async def get_states(self, config, device_ids):
        async with httpx.AsyncClient() as c:
            r = await c.get(f"{API}/lights/all", headers=self._h(config))
            if r.status_code != 200:
                return {}
        id_set = set(device_ids)
        return {
            d["id"]: ("ON" if d.get("power") == "on" else "OFF")
            for d in r.json()
            if d["id"] in id_set
        }

    async def send_command(self, config, device_id, command, params={}):
        power = "on" if command.upper() == "ON" else "off"
        payload: dict = {"power": power}
        if "brightness" in params:
            payload["brightness"] = float(params["brightness"])
        if "color" in params:
            payload["color"] = params["color"]
        async with httpx.AsyncClient() as c:
            r = await c.put(
                f"{API}/lights/id:{device_id}/state",
                headers=self._h(config),
                json=payload,
            )
            if r.status_code not in (200, 207):
                raise ValueError(f"LIFX command failed: {r.text}")
