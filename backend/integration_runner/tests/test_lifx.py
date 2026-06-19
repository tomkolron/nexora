import pytest
import respx
import httpx
from plugins.lifx import LIFXPlugin

API = "https://api.lifx.com/v1"

@pytest.fixture
def plugin():
    return LIFXPlugin()

@pytest.fixture
def cfg():
    return {"token": "fake-lifx-token"}

LIGHTS_RESPONSE = [
    {"id": "d073d5001111", "label": "Desk Light",    "power": "on",  "product": {"name": "LIFX Mini Color"}},
    {"id": "d073d5002222", "label": "Ceiling Bulb",  "power": "off", "product": {"name": "LIFX A19"}},
]


@respx.mock
@pytest.mark.asyncio
async def test_validate_ok(plugin, cfg):
    respx.get(f"{API}/lights/all").mock(return_value=httpx.Response(200, json=LIGHTS_RESPONSE))
    await plugin.validate(cfg)


@respx.mock
@pytest.mark.asyncio
async def test_validate_bad_token(plugin, cfg):
    respx.get(f"{API}/lights/all").mock(return_value=httpx.Response(401))
    with pytest.raises(ValueError, match="Invalid LIFX token"):
        await plugin.validate(cfg)


@respx.mock
@pytest.mark.asyncio
async def test_list_devices(plugin, cfg):
    respx.get(f"{API}/lights/all").mock(return_value=httpx.Response(200, json=LIGHTS_RESPONSE))
    devices = await plugin.list_devices(cfg)
    assert len(devices) == 2
    assert devices[0].external_id == "d073d5001111"
    assert devices[0].name == "Desk Light"
    assert devices[0].device_type == "light"
    assert devices[0].model == "LIFX Mini Color"


@respx.mock
@pytest.mark.asyncio
async def test_get_states(plugin, cfg):
    respx.get(f"{API}/lights/all").mock(return_value=httpx.Response(200, json=LIGHTS_RESPONSE))
    states = await plugin.get_states(cfg, ["d073d5001111", "d073d5002222"])
    assert states["d073d5001111"] == "ON"
    assert states["d073d5002222"] == "OFF"


@respx.mock
@pytest.mark.asyncio
async def test_get_states_filters_to_requested(plugin, cfg):
    respx.get(f"{API}/lights/all").mock(return_value=httpx.Response(200, json=LIGHTS_RESPONSE))
    states = await plugin.get_states(cfg, ["d073d5001111"])
    assert "d073d5001111" in states
    assert "d073d5002222" not in states


@respx.mock
@pytest.mark.asyncio
async def test_send_on(plugin, cfg):
    route = respx.put(f"{API}/lights/id:d073d5001111/state").mock(
        return_value=httpx.Response(207, json={"results": [{"status": "ok"}]})
    )
    await plugin.send_command(cfg, "d073d5001111", "ON")
    import json
    body = json.loads(route.calls[0].request.content)
    assert body["power"] == "on"


@respx.mock
@pytest.mark.asyncio
async def test_send_off(plugin, cfg):
    route = respx.put(f"{API}/lights/id:d073d5001111/state").mock(
        return_value=httpx.Response(207, json={"results": [{"status": "ok"}]})
    )
    await plugin.send_command(cfg, "d073d5001111", "OFF")
    import json
    assert json.loads(route.calls[0].request.content)["power"] == "off"


@respx.mock
@pytest.mark.asyncio
async def test_send_with_brightness(plugin, cfg):
    route = respx.put(f"{API}/lights/id:d073d5001111/state").mock(
        return_value=httpx.Response(207, json={"results": [{"status": "ok"}]})
    )
    await plugin.send_command(cfg, "d073d5001111", "ON", {"brightness": "0.5"})
    import json
    body = json.loads(route.calls[0].request.content)
    assert body["brightness"] == 0.5


@respx.mock
@pytest.mark.asyncio
async def test_auth_header(plugin, cfg):
    route = respx.get(f"{API}/lights/all").mock(return_value=httpx.Response(200, json=LIGHTS_RESPONSE))
    await plugin.list_devices(cfg)
    assert route.calls[0].request.headers["authorization"] == "Bearer fake-lifx-token"
