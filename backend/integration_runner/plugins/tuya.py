"""
Tuya IoT Cloud integration using the official tuya-iot-python-sdk.
Covers 400+ brands: SmartLife, Teckin, Gosund, Feit, Treatlife, Aubess, and more.
"""
from plugin_base import CredentialField, IntegrationPlugin, PluginDevice

_CAT_MAP = {
    "cz": "switch", "pc": "switch", "kg": "switch", "tdq": "switch",
    "dj": "light", "dd": "light", "fwd": "light", "xdd": "light",
    "wsdcg": "sensor", "co2bj": "sensor", "hjjcy": "sensor",
    "kt": "climate", "fs": "switch",
    "cl": "cover", "clkg": "cover",
}


def _client(config: dict):
    try:
        from tuya_iot import TuyaOpenAPI
    except ImportError:
        raise ValueError("tuya-iot-python-sdk not installed: pip install tuya-iot-python-sdk")

    region_map = {
        "us": "https://openapi.tuyaus.com",
        "eu": "https://openapi.tuyaeu.com",
        "in": "https://openapi.tuyain.com",
        "cn": "https://openapi.tuyacn.com",
    }
    endpoint = region_map.get(config.get("region", "us"), "https://openapi.tuyaus.com")
    api = TuyaOpenAPI(endpoint, config["access_id"], config["access_secret"])
    api.connect(
        username=config["username"],
        password=config["password"],
        country_code=config.get("country_code", "1"),
        schema="smartlife",
    )
    return api


class TuyaPlugin(IntegrationPlugin):
    id = "tuya"
    name = "Tuya / SmartLife"
    description = "SmartLife, Teckin, Gosund, Feit, Treatlife and 400+ Tuya-based brands"
    requires = ("tuya_iot",)
    credentials_fields = [
        CredentialField("access_id", "Access ID", placeholder="From iot.tuya.com → Cloud → Project"),
        CredentialField("access_secret", "Access Secret", secret=True, placeholder="From iot.tuya.com → Cloud → Project"),
        CredentialField("username", "App Email", placeholder="Your SmartLife / Tuya app account email"),
        CredentialField("password", "App Password", secret=True),
        CredentialField("country_code", "Country Code", placeholder="1 for US, 44 for UK, 49 for DE…"),
        CredentialField("region", "Region", placeholder="us / eu / in / cn", required=False),
    ]

    async def validate(self, config):
        api = _client(config)
        if not api.is_connect():
            raise ValueError("Failed to authenticate with Tuya — check credentials and region")

    async def list_devices(self, config):
        api = _client(config)
        result = api.get("/v1.0/iot-01/associated-users/devices", {"size": 100, "last_row_key": ""})
        out = []
        for d in result.get("result", {}).get("list", []):
            cat = d.get("category", "cz")
            dtype = _CAT_MAP.get(cat, "switch")
            out.append(PluginDevice(
                external_id=d["id"],
                name=d.get("name", d["id"]),
                device_type=dtype,
                model=d.get("product_name", ""),
            ))
        return out

    async def get_states(self, config, device_ids):
        api = _client(config)
        states = {}
        for did in device_ids:
            r = api.get(f"/v1.0/devices/{did}/status")
            for item in r.get("result", []):
                if item.get("code") in ("switch_1", "switch", "power"):
                    states[did] = "ON" if item.get("value") else "OFF"
                    break
        return states

    async def send_command(self, config, device_id, command, params={}):
        api = _client(config)
        value = command.upper() == "ON"
        api.post(
            f"/v1.0/devices/{device_id}/commands",
            {"commands": [{"code": "switch_1", "value": value}]},
        )
