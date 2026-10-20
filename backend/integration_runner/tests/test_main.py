"""
HTTP-level tests for the runner API the Rust backend talks to: plugin listing,
credential pre-checks, and turning plugin failures into readable messages.
"""
import httpx
import pytest
from fastapi.testclient import TestClient

import main
from plugin_base import CredentialField, IntegrationPlugin, PluginDevice


class _Fake(IntegrationPlugin):
    id = "fake"
    name = "Fake"
    description = "test plugin"
    credentials_fields = [
        CredentialField("host", "Host"),
        CredentialField("password", "Password", secret=True, required=False),
    ]
    error: Exception | None = None

    async def validate(self, config):
        if self.error:
            raise self.error

    async def list_devices(self, config):
        if self.error:
            raise self.error
        return [PluginDevice("d1", "Lamp", "light", "L1")]

    async def get_states(self, config, device_ids):
        return {d: "ON" for d in device_ids}

    async def send_command(self, config, device_id, command, params={}):
        if self.error:
            raise self.error


class _NeedsLib(_Fake):
    id = "needslib"
    name = "Needs Lib"
    requires = ("definitely_not_an_installed_module_xyz",)


@pytest.fixture
def client(monkeypatch):
    fake = _Fake()
    monkeypatch.setattr(main, "_plugins", {"fake": fake, "needslib": _NeedsLib()})
    # Bypass the startup hook so the real plugins aren't loaded over the fakes.
    monkeypatch.setattr(main, "_load_plugins", lambda: None)
    with TestClient(main.app) as c:
        c.fake = fake
        yield c


def _post(client, path, config, **extra):
    return client.post(path, json={"config": config, **extra})


def test_plugins_report_availability(client):
    by_id = {p["id"]: p for p in client.get("/plugins").json()}
    assert by_id["fake"]["available"] is True
    assert by_id["fake"]["unavailable_reason"] is None
    assert by_id["needslib"]["available"] is False
    assert "definitely_not_an_installed_module_xyz" in by_id["needslib"]["unavailable_reason"]
    assert by_id["fake"]["credentials_fields"][1]["required"] is False


def test_validate_ok(client):
    r = _post(client, "/plugins/fake/validate", {"host": "1.2.3.4"})
    assert r.status_code == 200


def test_missing_required_field_is_a_400_naming_the_field(client):
    r = _post(client, "/plugins/fake/validate", {"host": "  "})
    assert r.status_code == 400
    assert r.json()["detail"] == "Host is required"


def test_optional_field_may_be_omitted(client):
    r = _post(client, "/plugins/fake/devices", {"host": "h"})
    assert r.status_code == 200
    assert r.json()[0]["external_id"] == "d1"


def test_unavailable_plugin_is_rejected_cleanly(client):
    r = _post(client, "/plugins/needslib/validate", {"host": "h"})
    assert r.status_code == 400
    assert "isn't installed" in r.json()["detail"]


def test_unknown_plugin_is_404(client):
    r = _post(client, "/plugins/nope/validate", {})
    assert r.status_code == 404
    assert r.json()["detail"] == "Unknown integration 'nope'"


def test_value_error_message_is_passed_through(client):
    client.fake.error = ValueError("Invalid API key")
    r = _post(client, "/plugins/fake/validate", {"host": "h"})
    assert r.status_code == 400
    assert r.json()["detail"] == "Invalid API key"


def test_auth_rejection_from_vendor_is_a_credentials_error(client):
    req = httpx.Request("GET", "https://vendor.example/devices")
    resp = httpx.Response(401, request=req)
    client.fake.error = httpx.HTTPStatusError("401", request=req, response=resp)
    r = _post(client, "/plugins/fake/devices", {"host": "h"})
    assert r.status_code == 400
    assert r.json()["detail"] == "Fake rejected these credentials"


def test_unreachable_vendor_is_a_502(client):
    client.fake.error = httpx.ConnectError("connection refused")
    r = _post(client, "/plugins/fake/command", {"host": "h"}, device_id="d1", command="ON")
    assert r.status_code == 502
    assert r.json()["detail"].startswith("Couldn't reach Fake")


def test_unexpected_error_names_the_plugin_and_action(client):
    client.fake.error = KeyError("boom")
    r = _post(client, "/plugins/fake/devices", {"host": "h"})
    assert r.status_code == 500
    assert r.json()["detail"].startswith("Fake device discovery failed")
