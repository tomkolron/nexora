"""
Demo plugin tests — no HTTP mocking needed since it's fully in-memory.
Also acts as a specification for what every plugin must satisfy.
"""
import pytest
from plugins.demo import DemoPlugin, _state

@pytest.fixture
def plugin():
    return DemoPlugin()

@pytest.fixture
def cfg():
    return {"api_key": "test123"}

@pytest.fixture(autouse=True)
def reset_state():
    # Reset demo state before each test so tests are independent
    _state.update({
        "demo-switch-1": "ON",
        "demo-switch-2": "OFF",
        "demo-light-1":  "ON",
        "demo-cover-1":  "OFF",
    })
    yield


@pytest.mark.asyncio
async def test_validate_ok(plugin, cfg):
    await plugin.validate(cfg)


@pytest.mark.asyncio
async def test_validate_empty_key_rejected(plugin):
    with pytest.raises(ValueError):
        await plugin.validate({"api_key": ""})

    with pytest.raises(ValueError):
        await plugin.validate({})


@pytest.mark.asyncio
async def test_list_devices_returns_all(plugin, cfg):
    devices = await plugin.list_devices(cfg)
    assert len(devices) == 5


@pytest.mark.asyncio
async def test_list_devices_have_required_fields(plugin, cfg):
    devices = await plugin.list_devices(cfg)
    for d in devices:
        assert d.external_id
        assert d.name
        assert d.device_type in ("switch", "light", "sensor", "climate", "cover", "media_player")


@pytest.mark.asyncio
async def test_get_states_returns_known_ids(plugin, cfg):
    states = await plugin.get_states(cfg, ["demo-switch-1", "demo-switch-2"])
    assert states["demo-switch-1"] == "ON"
    assert states["demo-switch-2"] == "OFF"


@pytest.mark.asyncio
async def test_send_on(plugin, cfg):
    await plugin.send_command(cfg, "demo-switch-2", "ON")
    states = await plugin.get_states(cfg, ["demo-switch-2"])
    assert states["demo-switch-2"] == "ON"


@pytest.mark.asyncio
async def test_send_off(plugin, cfg):
    await plugin.send_command(cfg, "demo-switch-1", "OFF")
    states = await plugin.get_states(cfg, ["demo-switch-1"])
    assert states["demo-switch-1"] == "OFF"


@pytest.mark.asyncio
async def test_toggle(plugin, cfg):
    await plugin.send_command(cfg, "demo-switch-1", "TOGGLE")
    states = await plugin.get_states(cfg, ["demo-switch-1"])
    assert states["demo-switch-1"] == "OFF"  # was ON, now OFF


@pytest.mark.asyncio
async def test_unknown_device_raises(plugin, cfg):
    with pytest.raises(ValueError, match="Unknown demo device"):
        await plugin.send_command(cfg, "nonexistent-id", "ON")
