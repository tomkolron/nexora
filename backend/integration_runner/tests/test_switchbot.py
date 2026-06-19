import pytest
import respx
import httpx
from plugins.switchbot import SwitchBotPlugin

API = "https://api.switch-bot.com/v1.1"

@pytest.fixture
def plugin():
    return SwitchBotPlugin()

@pytest.fixture
def cfg():
    return {"token": "fake-token", "secret": "fake-secret"}

DEVICE_LIST_RESPONSE = {
    "statusCode": 100,
    "body": {
        "deviceList": [
            {"deviceId": "aaa111", "deviceName": "Living Room Plug", "deviceType": "Plug Mini (US)"},
            {"deviceId": "bbb222", "deviceName": "Bedroom Bot",      "deviceType": "Bot"},
            {"deviceId": "ccc333", "deviceName": "Hallway Meter",    "deviceType": "Meter"},
            {"deviceId": "ddd444", "deviceName": "Kitchen Light",    "deviceType": "Color Bulb"},
        ]
    }
}


# ── validate ──────────────────────────────────────────────────────────────────

@respx.mock
@pytest.mark.asyncio
async def test_validate_ok(plugin, cfg):
    respx.get(f"{API}/devices").mock(return_value=httpx.Response(200, json=DEVICE_LIST_RESPONSE))
    await plugin.validate(cfg)  # must not raise


@respx.mock
@pytest.mark.asyncio
async def test_validate_bad_credentials(plugin, cfg):
    respx.get(f"{API}/devices").mock(return_value=httpx.Response(401))
    with pytest.raises(ValueError, match="Invalid SwitchBot credentials"):
        await plugin.validate(cfg)


# ── list_devices ──────────────────────────────────────────────────────────────

@respx.mock
@pytest.mark.asyncio
async def test_list_devices_returns_all(plugin, cfg):
    respx.get(f"{API}/devices").mock(return_value=httpx.Response(200, json=DEVICE_LIST_RESPONSE))
    devices = await plugin.list_devices(cfg)
    assert len(devices) == 4


@respx.mock
@pytest.mark.asyncio
async def test_list_devices_type_mapping(plugin, cfg):
    respx.get(f"{API}/devices").mock(return_value=httpx.Response(200, json=DEVICE_LIST_RESPONSE))
    devices = {d.external_id: d for d in await plugin.list_devices(cfg)}

    assert devices["aaa111"].device_type == "switch"   # Plug Mini (US)
    assert devices["bbb222"].device_type == "switch"   # Bot
    assert devices["ccc333"].device_type == "sensor"   # Meter
    assert devices["ddd444"].device_type == "light"    # Color Bulb


@respx.mock
@pytest.mark.asyncio
async def test_list_devices_preserves_name(plugin, cfg):
    respx.get(f"{API}/devices").mock(return_value=httpx.Response(200, json=DEVICE_LIST_RESPONSE))
    devices = await plugin.list_devices(cfg)
    assert devices[0].name == "Living Room Plug"
    assert devices[0].external_id == "aaa111"


# ── get_states ────────────────────────────────────────────────────────────────

@respx.mock
@pytest.mark.asyncio
async def test_get_states_on(plugin, cfg):
    respx.get(f"{API}/devices/aaa111/status").mock(return_value=httpx.Response(200, json={
        "statusCode": 100,
        "body": {"power": "on", "voltage": 120, "weight": 0},
    }))
    states = await plugin.get_states(cfg, ["aaa111"])
    assert states["aaa111"] == "ON"


@respx.mock
@pytest.mark.asyncio
async def test_get_states_off(plugin, cfg):
    respx.get(f"{API}/devices/aaa111/status").mock(return_value=httpx.Response(200, json={
        "statusCode": 100,
        "body": {"power": "off"},
    }))
    states = await plugin.get_states(cfg, ["aaa111"])
    assert states["aaa111"] == "OFF"


@respx.mock
@pytest.mark.asyncio
async def test_get_states_skips_failed_device(plugin, cfg):
    respx.get(f"{API}/devices/aaa111/status").mock(return_value=httpx.Response(200, json={
        "statusCode": 100, "body": {"power": "on"},
    }))
    respx.get(f"{API}/devices/bbb222/status").mock(return_value=httpx.Response(500))
    states = await plugin.get_states(cfg, ["aaa111", "bbb222"])
    assert "aaa111" in states
    assert "bbb222" not in states


# ── send_command ──────────────────────────────────────────────────────────────

@respx.mock
@pytest.mark.asyncio
async def test_send_on_command(plugin, cfg):
    route = respx.post(f"{API}/devices/aaa111/commands").mock(
        return_value=httpx.Response(200, json={"statusCode": 100})
    )
    await plugin.send_command(cfg, "aaa111", "ON")
    assert route.called
    body = route.calls[0].request.content
    import json
    payload = json.loads(body)
    assert payload["command"] == "turnOn"


@respx.mock
@pytest.mark.asyncio
async def test_send_off_command(plugin, cfg):
    route = respx.post(f"{API}/devices/aaa111/commands").mock(
        return_value=httpx.Response(200, json={"statusCode": 100})
    )
    await plugin.send_command(cfg, "aaa111", "OFF")
    body = route.calls[0].request.content
    import json
    assert json.loads(body)["command"] == "turnOff"


@respx.mock
@pytest.mark.asyncio
async def test_send_command_raises_on_failure(plugin, cfg):
    respx.post(f"{API}/devices/aaa111/commands").mock(return_value=httpx.Response(400, text="Bad request"))
    with pytest.raises(ValueError, match="SwitchBot command failed"):
        await plugin.send_command(cfg, "aaa111", "ON")


# ── auth headers ──────────────────────────────────────────────────────────────

@respx.mock
@pytest.mark.asyncio
async def test_auth_headers_present(plugin, cfg):
    route = respx.get(f"{API}/devices").mock(return_value=httpx.Response(200, json=DEVICE_LIST_RESPONSE))
    await plugin.list_devices(cfg)
    headers = route.calls[0].request.headers
    assert "authorization" in headers
    assert "sign" in headers
    assert "t" in headers
    assert "nonce" in headers
