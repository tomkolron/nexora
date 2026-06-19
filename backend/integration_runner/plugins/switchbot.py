import base64
import hashlib
import hmac
import time
import uuid

import httpx

from plugin_base import CredentialField, IntegrationPlugin, PluginDevice

API = "https://api.switch-bot.com/v1.1"

_TYPE_MAP = {
    "Bot": "switch",
    "Plug": "switch",
    "Plug Mini (US)": "switch",
    "Plug Mini (JP)": "switch",
    "Color Bulb": "light",
    "Strip Light": "light",
    "Ceiling Light": "light",
    "Ceiling Light Pro": "light",
    "Meter": "sensor",
    "MeterPlus": "sensor",
    "Outdoor Meter": "sensor",
    "Motion Sensor": "sensor",
    "Contact Sensor": "sensor",
    "Curtain": "cover",
    "Curtain3": "cover",
    "Lock": "switch",
    "Lock Pro": "switch",
    "Humidifier": "switch",
    "Air Purifier": "switch",
    "Robot Vacuum Cleaner S1": "switch",
    "Robot Vacuum Cleaner S1 Plus": "switch",
}


def _headers(token: str, secret: str) -> dict:
    t = str(round(time.time() * 1000))
    nonce = str(uuid.uuid4())
    sign = base64.b64encode(
        hmac.new(secret.encode(), (token + t + nonce).encode(), hashlib.sha256).digest()
    ).decode()
    return {"Authorization": token, "t": t, "sign": sign, "nonce": nonce}


class SwitchBotPlugin(IntegrationPlugin):
    id = "switchbot"
    name = "SwitchBot"
    description = "SwitchBot smart home devices via official cloud API"
    credentials_fields = [
        CredentialField("token", "API Token", secret=True, placeholder="From SwitchBot app → Profile → Preferences"),
        CredentialField("secret", "Client Secret", secret=True, placeholder="From SwitchBot app → Profile → Preferences"),
    ]

    async def validate(self, config):
        async with httpx.AsyncClient() as c:
            r = await c.get(f"{API}/devices", headers=_headers(config["token"], config["secret"]))
            if r.status_code != 200:
                raise ValueError("Invalid SwitchBot credentials — check token and secret")

    async def list_devices(self, config):
        async with httpx.AsyncClient() as c:
            r = await c.get(f"{API}/devices", headers=_headers(config["token"], config["secret"]))
            r.raise_for_status()
        out = []
        for d in r.json().get("body", {}).get("deviceList", []):
            dtype = _TYPE_MAP.get(d.get("deviceType", ""), "switch")
            out.append(PluginDevice(
                external_id=d["deviceId"],
                name=d.get("deviceName", d["deviceId"]),
                device_type=dtype,
                model=d.get("deviceType", ""),
            ))
        return out

    async def get_states(self, config, device_ids):
        token, secret = config["token"], config["secret"]
        states = {}
        async with httpx.AsyncClient() as c:
            for did in device_ids:
                try:
                    r = await c.get(f"{API}/devices/{did}/status", headers=_headers(token, secret))
                    if r.status_code == 200:
                        body = r.json().get("body", {})
                        states[did] = "ON" if body.get("power") == "on" else "OFF"
                except Exception:
                    pass
        return states

    async def send_command(self, config, device_id, command, params={}):
        token, secret = config["token"], config["secret"]
        cmd = {"ON": "turnOn", "OFF": "turnOff"}.get(command.upper(), command)
        async with httpx.AsyncClient() as c:
            r = await c.post(
                f"{API}/devices/{device_id}/commands",
                headers=_headers(token, secret),
                json={"command": cmd, "parameter": "default", "commandType": "command"},
            )
            if r.status_code != 200:
                raise ValueError(f"SwitchBot command failed: {r.text}")
