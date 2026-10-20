"""
Meross smart plugs, power strips, garage openers, and switches.
pip install meross_iot
"""
from plugin_base import CredentialField, IntegrationPlugin, PluginDevice

_MEROSS_API = "https://iotx-us.meross.com"


class MerossPlugin(IntegrationPlugin):
    id = "meross"
    name = "Meross"
    description = "Meross smart plugs, power strips, and switches via cloud API"
    requires = ("meross_iot",)
    credentials_fields = [
        CredentialField("email", "Meross Account Email", placeholder="Email used in Meross app"),
        CredentialField("password", "Meross Account Password", secret=True),
    ]

    async def _connect(self, config):
        try:
            from meross_iot.http_api import MerossHttpClient
            from meross_iot.manager import MerossManager
        except ImportError:
            raise ValueError("meross_iot not installed: pip install meross_iot")
        client = await MerossHttpClient.async_from_user_password(
            api_base_url=_MEROSS_API,
            email=config["email"],
            password=config["password"],
        )
        manager = MerossManager(meross_client=client)
        await manager.async_init()
        return manager, client

    async def validate(self, config):
        manager, client = await self._connect(config)
        manager.close()
        await client.async_logout()

    async def list_devices(self, config):
        manager, client = await self._connect(config)
        try:
            await manager.async_device_discovery()
            devices = manager.find_devices()
            return [
                PluginDevice(
                    external_id=d.uuid,
                    name=d.name,
                    device_type="switch",
                    model=d.type,
                )
                for d in devices
            ]
        finally:
            manager.close()
            await client.async_logout()

    async def get_states(self, config, device_ids):
        manager, client = await self._connect(config)
        try:
            await manager.async_device_discovery()
            states = {}
            for did in device_ids:
                devs = manager.find_devices(device_uuids=[did])
                if devs:
                    await devs[0].async_update()
                    states[did] = "ON" if devs[0].is_on(channel=0) else "OFF"
            return states
        finally:
            manager.close()
            await client.async_logout()

    async def send_command(self, config, device_id, command, params={}):
        manager, client = await self._connect(config)
        try:
            await manager.async_device_discovery()
            devs = manager.find_devices(device_uuids=[device_id])
            if not devs:
                raise ValueError(f"Device {device_id} not found")
            dev = devs[0]
            if command.upper() == "ON":
                await dev.async_turn_on(channel=0)
            else:
                await dev.async_turn_off(channel=0)
        finally:
            manager.close()
            await client.async_logout()
