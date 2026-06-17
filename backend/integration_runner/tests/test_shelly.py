"""
Shelly tests cover local HTTP — httpx mocking simulates a device on the LAN.
"""
import pytest
import respx
import httpx
from plugins.shelly import ShellyPlugin

@pytest.fixture
def plugin():
    return ShellyPlugin()

@pytest.fixture
def cfg():
    return {"host": "192.168.1.100"}

@pytest.fixture
def cfg_auth():
    return {"host": "192.168.1.100", "username": "admin", "password": "secret"}


SHELLY_INFO = {"type": "SHSW-1", "name": "Kitchen Switch", "mac": "AABBCC001122"}
RELAY_ON  = {"ison": True,  "has_timer": False, "source": "http"}
RELAY_OFF = {"ison": False, "has_timer": False, "source": "http"}


@respx.mock
@pytest.mark.asyncio
async def test_validate_ok(plugin, cfg):
    respx.get("http://192.168.1.100/shelly").mock(return_value=httpx.Response(200, json=SHELLY_INFO))
    await plugin.validate(cfg)


@respx.mock
@pytest.mark.asyncio
async def test_validate_unreachable(plugin, cfg):
    respx.get("http://192.168.1.100/shelly").mock(side_effect=httpx.ConnectError("refused"))
    with pytest.raises(ValueError, match="Cannot reach"):
        await plugin.validate(cfg)


@respx.mock
@pytest.mark.asyncio
async def test_validate_timeout(plugin, cfg):
    respx.get("http://192.168.1.100/shelly").mock(side_effect=httpx.TimeoutException("timeout"))
    with pytest.raises(ValueError, match="Timeout"):
        await plugin.validate(cfg)


@respx.mock
@pytest.mark.asyncio
async def test_list_devices(plugin, cfg):
    respx.get("http://192.168.1.100/shelly").mock(return_value=httpx.Response(200, json=SHELLY_INFO))
    devices = await plugin.list_devices(cfg)
    assert len(devices) == 1
    assert devices[0].name == "Kitchen Switch"
    assert devices[0].device_type == "switch"
    assert devices[0].model == "SHSW-1"
    assert devices[0].external_id == "192.168.1.100:relay0"


@respx.mock
@pytest.mark.asyncio
async def test_get_state_on(plugin, cfg):
    respx.get("http://192.168.1.100/relay/0").mock(return_value=httpx.Response(200, json=RELAY_ON))
    states = await plugin.get_states(cfg, ["192.168.1.100:relay0"])
    assert states["192.168.1.100:relay0"] == "ON"


@respx.mock
@pytest.mark.asyncio
async def test_get_state_off(plugin, cfg):
    respx.get("http://192.168.1.100/relay/0").mock(return_value=httpx.Response(200, json=RELAY_OFF))
    states = await plugin.get_states(cfg, ["192.168.1.100:relay0"])
    assert states["192.168.1.100:relay0"] == "OFF"


@respx.mock
@pytest.mark.asyncio
async def test_send_on(plugin, cfg):
    route = respx.get("http://192.168.1.100/relay/0").mock(
        return_value=httpx.Response(200, json=RELAY_ON)
    )
    await plugin.send_command(cfg, "192.168.1.100:relay0", "ON")
    assert route.calls[0].request.url.params["turn"] == "on"


@respx.mock
@pytest.mark.asyncio
async def test_send_off(plugin, cfg):
    route = respx.get("http://192.168.1.100/relay/0").mock(
        return_value=httpx.Response(200, json=RELAY_OFF)
    )
    await plugin.send_command(cfg, "192.168.1.100:relay0", "OFF")
    assert route.calls[0].request.url.params["turn"] == "off"


@respx.mock
@pytest.mark.asyncio
async def test_no_auth_when_not_configured(plugin, cfg):
    route = respx.get("http://192.168.1.100/shelly").mock(
        return_value=httpx.Response(200, json=SHELLY_INFO)
    )
    await plugin.validate(cfg)
    # No Authorization header should be sent when username is empty
    assert "authorization" not in route.calls[0].request.headers
