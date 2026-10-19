"""
TP-Link Kasa smart plugs, switches, and bulbs.
Uses python-kasa for local LAN discovery — requires backend on same network.
pip install python-kasa
"""
from plugin_base import CredentialField, IntegrationPlugin, PluginDevice


class KasaPlugin(IntegrationPlugin):
    id = "kasa"
    name = "TP-Link Kasa"
    description = "TP-Link Kasa plugs, switches, and bulbs via local LAN (same network as Nexora backend)"
    requires = ("kasa",)
    credentials_fields = [
        CredentialField("username", "TP-Link Cloud Email", placeholder="Account used in the Kasa app"),
        CredentialField("password", "TP-Link Cloud Password", secret=True),
    ]

    async def validate(self, config):
        try:
            from kasa import Credentials, Discover
        except ImportError:
            raise ValueError("python-kasa not installed: pip install python-kasa")
        creds = Credentials(config["username"], config["password"])
        # Discovery with short timeout; success even with 0 devices = valid credentials
        await Discover.discover(credentials=creds, timeout=3)

    async def list_devices(self, config):
        try:
            from kasa import Credentials, Discover
        except ImportError:
            raise ValueError("python-kasa not installed")
        creds = Credentials(config["username"], config["password"])
        found = await Discover.discover(credentials=creds, timeout=5)
        out = []
        for addr, dev in found.items():
            await dev.update()
            model = getattr(dev, "model", "")
            dtype = "light" if any(k in model.lower() for k in ("bulb", "strip", "color")) else "switch"
            out.append(PluginDevice(
                external_id=addr,
                name=getattr(dev, "alias", None) or addr,
                device_type=dtype,
                model=model,
            ))
        return out

    async def get_states(self, config, device_ids):
        try:
            from kasa import Credentials, SmartDevice
        except ImportError:
            return {}
        creds = Credentials(config["username"], config["password"])
        states = {}
        for ip in device_ids:
            try:
                dev = SmartDevice(ip, credentials=creds)
                await dev.update()
                states[ip] = "ON" if dev.is_on else "OFF"
            except Exception:
                pass
        return states

    async def send_command(self, config, device_id, command, params={}):
        try:
            from kasa import Credentials, SmartDevice
        except ImportError:
            raise ValueError("python-kasa not installed")
        creds = Credentials(config["username"], config["password"])
        dev = SmartDevice(device_id, credentials=creds)
        await dev.update()
        if command.upper() == "ON":
            await dev.turn_on()
        else:
            await dev.turn_off()
