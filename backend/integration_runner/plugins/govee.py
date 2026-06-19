import httpx

from plugin_base import CredentialField, IntegrationPlugin, PluginDevice

API = "https://openapi.api.govee.com/router/api/v1"


class GoveePlugin(IntegrationPlugin):
    id = "govee"
    name = "Govee"
    description = "Govee lights, strips, heaters, humidifiers and sensors"
    credentials_fields = [
        CredentialField(
            "api_key", "API Key", secret=True,
            placeholder="Govee Home app → Profile → About Us → Apply for API Key"
        ),
    ]

    def _h(self, config):
        return {"Govee-API-Key": config["api_key"], "Content-Type": "application/json"}

    async def validate(self, config):
        async with httpx.AsyncClient() as c:
            r = await c.get(f"{API}/user/devices", headers=self._h(config))
            if r.status_code == 401:
                raise ValueError("Invalid Govee API key")

    async def list_devices(self, config):
        async with httpx.AsyncClient() as c:
            r = await c.get(f"{API}/user/devices", headers=self._h(config))
            r.raise_for_status()
        out = []
        for d in r.json().get("data", []):
            sku = d.get("sku", "")
            dtype = "sensor" if "TH" in sku else "light"
            out.append(PluginDevice(
                external_id=d["device"],
                name=d.get("deviceName", d["device"]),
                device_type=dtype,
                model=sku,
            ))
        return out

    async def get_states(self, config, device_ids):
        # Govee v1 has no bulk state; return unknown for now (state updates arrive via command response)
        return {did: "UNKNOWN" for did in device_ids}

    async def send_command(self, config, device_id, command, params={}):
        sku = params.get("sku", "")
        cmd = command.upper()
        if cmd in ("ON", "TURNON"):
            value = 1
        elif cmd in ("OFF", "TURNOFF"):
            value = 0
        else:
            raise ValueError(f"Govee only supports on/off commands, got: {command!r}")
        payload = {
            "requestId": "nexora",
            "payload": {
                "sku": sku,
                "device": device_id,
                "capability": {
                    "type": "devices.capabilities.on_off",
                    "instance": "powerSwitch",
                    "value": value,
                },
            },
        }
        async with httpx.AsyncClient() as c:
            r = await c.post(f"{API}/device/control", headers=self._h(config), json=payload)
            if r.status_code not in (200, 201):
                raise ValueError(f"Govee command failed: {r.text}")
