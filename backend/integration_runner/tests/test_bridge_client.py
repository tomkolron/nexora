"""
Tests for BridgeHttpClient input validation and make_http_client routing.
"""
import pytest

from bridge_client import BridgeHttpClient, make_http_client


# ── Topic-injection guards ─────────────────────────────────────────────────────

@pytest.mark.parametrize("bad_id", ["device/evil", "device#bad", "device+wild"])
def test_invalid_device_id_rejected(bad_id):
    with pytest.raises(ValueError, match="bridge_device_id"):
        BridgeHttpClient("user-abc", bad_id)


@pytest.mark.parametrize("bad_uid", ["user/evil", "user#bad", "user+wild"])
def test_invalid_user_id_rejected(bad_uid):
    with pytest.raises(ValueError, match="user_id"):
        BridgeHttpClient(bad_uid, "device-abc")


def test_empty_device_id_rejected():
    with pytest.raises(ValueError, match="bridge_device_id"):
        BridgeHttpClient("user-abc", "")


def test_empty_user_id_rejected():
    with pytest.raises(ValueError, match="user_id"):
        BridgeHttpClient("", "device-abc")


def test_valid_ids_accepted():
    client = BridgeHttpClient("user-abc-123", "device-def-456")
    assert client._req_topic == "home/user-abc-123/devices/device-def-456/bridge/req"
    assert client._res_topic == "home/user-abc-123/devices/device-def-456/bridge/res"


# ── make_http_client routing ───────────────────────────────────────────────────

def test_no_bridge_returns_httpx_client():
    import httpx
    client = make_http_client({"api_key": "tok"})
    assert isinstance(client, httpx.AsyncClient)


def test_empty_bridge_device_id_returns_httpx_client():
    import httpx
    client = make_http_client({"bridge_device_id": ""})
    assert isinstance(client, httpx.AsyncClient)


def test_bridge_device_id_with_user_id_returns_bridge_client(monkeypatch):
    # MQTT_BROKER is a module-level constant; patch the attribute directly.
    import bridge_client as bc
    monkeypatch.setattr(bc, "MQTT_BROKER", "broker.example.com")
    monkeypatch.setattr(bc, "NEXORA_USER_ID", "")
    client = make_http_client({
        "bridge_device_id": "abc123",
        "bridge_user_id": "user-xyz",
    })
    assert isinstance(client, BridgeHttpClient)
    assert client._device_id == "abc123"
    assert client._user_id == "user-xyz"


def test_bridge_device_id_without_user_raises(monkeypatch):
    import bridge_client as bc
    monkeypatch.setattr(bc, "MQTT_BROKER", "broker.example.com")
    monkeypatch.setattr(bc, "NEXORA_USER_ID", "")
    with pytest.raises(ValueError, match="NEXORA_USER_ID"):
        make_http_client({"bridge_device_id": "abc123"})
