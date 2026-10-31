"""
NexoraBridge HTTP client — routes local LAN HTTP requests through an ESP32 bridge
device via MQTT, letting the VPS integration runner reach devices that are only
accessible on the home network.

Usage in plugins (drop-in for httpx.AsyncClient):
    from bridge_client import make_http_client

    async with make_http_client(config) as http:
        r = await http.get(f"http://{host}/api", headers={...}, timeout=5.0)
        data = r.json()

If config["bridge_device_id"] is absent or empty, returns a plain httpx.AsyncClient.

Required env vars when bridge is in use:
  MQTT_HOST        — broker hostname (e.g. iot.yourapp.com)
  MQTT_PORT        — default 8883
  MQTT_USER        — MQTT username
  MQTT_PASSWORD    — MQTT password (or MQTT_PASSWORD_FILE: a file holding it,
                     e.g. a Docker Compose secret at /run/secrets/mqtt_password)
  NEXORA_USER_ID   — the user's Nexora account ID (used to build the MQTT topic)
  MQTT_TLS         — 1 (default) or 0 for plain-text broker
  MQTT_CA_CERT     — (optional) path to CA cert file; omit to use system CAs
"""

import asyncio
import json
import os
import ssl
from base64 import b64encode
from typing import Any
from urllib.parse import urlencode
from uuid import uuid4

import httpx


def _env_or_file(name: str) -> str:
    """$name, else the contents of the file $name_FILE points at (Compose
    mounts no file for an empty secret, so a missing file reads as empty)."""
    value = os.environ.get(name)
    path = os.environ.get(f"{name}_FILE")
    if value is None and path:
        try:
            with open(path) as f:
                value = f.read().rstrip("\r\n")
        except FileNotFoundError:
            pass
    return value or ""


MQTT_BROKER    = os.environ.get("MQTT_HOST", "")
MQTT_PORT      = int(os.environ.get("MQTT_PORT", "8883"))
MQTT_USER      = os.environ.get("MQTT_USER", "")
MQTT_PASS      = _env_or_file("MQTT_PASSWORD")
MQTT_TLS       = os.environ.get("MQTT_TLS", "1") == "1"
MQTT_CA_CERT   = os.environ.get("MQTT_CA_CERT", "")
NEXORA_USER_ID = os.environ.get("NEXORA_USER_ID", "")


def _tls_context() -> ssl.SSLContext | None:
    if not MQTT_TLS:
        return None
    ctx = ssl.create_default_context()
    if MQTT_CA_CERT:
        ctx.load_verify_locations(MQTT_CA_CERT)
    return ctx


class BridgeResponse:
    """Minimal response object with the same interface as httpx.Response."""

    def __init__(self, status_code: int, text: str):
        self.status_code = status_code
        self.text = text
        self._parsed: Any = None

    def json(self) -> Any:
        if self._parsed is None:
            self._parsed = json.loads(self.text)
        return self._parsed

    def raise_for_status(self) -> None:
        if self.status_code >= 400:
            raise ValueError(f"HTTP {self.status_code}: {self.text[:300]}")


class BridgeHttpClient:
    """
    Async HTTP client that forwards requests to an ESP32 bridge device over MQTT.
    The ESP32 makes the actual HTTP request on the local LAN and returns the response.

    Interface matches httpx.AsyncClient for get/post/put so existing plugin code
    works unchanged when swapped via make_http_client().
    """

    def __init__(self, user_id: str, device_id: str):
        for val, name in ((user_id, "user_id"), (device_id, "bridge_device_id")):
            if not val or any(c in val for c in ('/', '#', '+')):
                raise ValueError(f"Invalid {name}: must not contain '/', '#', or '+'")
        self._user_id   = user_id
        self._device_id = device_id
        self._req_topic = f"home/{user_id}/devices/{device_id}/bridge/req"
        self._res_topic = f"home/{user_id}/devices/{device_id}/bridge/res"

    async def _send(
        self,
        method: str,
        url: str,
        headers: dict | None = None,
        body: str | None = None,
        timeout: float = 8.0,
    ) -> BridgeResponse:
        try:
            import aiomqtt
        except ImportError:
            raise RuntimeError("aiomqtt not installed: pip install 'aiomqtt>=2.0'")

        req_id  = str(uuid4())
        payload = json.dumps({
            "id":      req_id,
            "method":  method,
            "url":     url,
            "headers": headers or {},
            "body":    body or "",
            "timeout": int(timeout),
        })

        result: dict | None = None

        async def _listen(client) -> None:
            nonlocal result
            async for message in client.messages:
                try:
                    data = json.loads(message.payload)
                    if data.get("id") == req_id:
                        result = data
                        return
                except json.JSONDecodeError:
                    pass

        tls_ctx = _tls_context()
        async with aiomqtt.Client(
            hostname=MQTT_BROKER,
            port=MQTT_PORT,
            username=MQTT_USER or None,
            password=MQTT_PASS or None,
            tls_context=tls_ctx,
        ) as client:
            await client.subscribe(self._res_topic)
            # Start listener as a task BEFORE publishing so no response can arrive
            # before we're watching — on a fast LAN the ESP32 can reply before the
            # broker would register a subscribe issued after publish.
            listen_task = asyncio.ensure_future(_listen(client))
            # Yield to the event loop so _listen's `async for` begins iterating
            # before the publish fires; without this sleep(0) the task is scheduled
            # but not yet running when the PUBLISH packet leaves the socket.
            await asyncio.sleep(0)
            await client.publish(self._req_topic, payload)
            try:
                # +3s gives the ESP32 headroom beyond its own HTTP timeout.
                await asyncio.wait_for(listen_task, timeout=timeout + 3)
            except asyncio.TimeoutError:
                listen_task.cancel()
                raise TimeoutError(
                    f"Bridge device '{self._device_id}' did not respond within {timeout:.0f}s. "
                    "Verify the device is online and bridge mode is enabled (dev.enableBridge())."
                )

        if result is None:
            raise TimeoutError(f"No response from bridge device '{self._device_id}'")
        if "error" in result:
            raise ConnectionError(f"Bridge error: {result['error']}")
        return BridgeResponse(result["status"], result["body"])

    @staticmethod
    def _auth_header(auth: tuple | None) -> dict:
        if not auth or not auth[0]:
            return {}
        cred = b64encode(f"{auth[0]}:{auth[1]}".encode()).decode()
        return {"Authorization": f"Basic {cred}"}

    async def get(
        self, url: str, *, headers=None, params=None, auth=None, timeout: float = 8.0
    ) -> BridgeResponse:
        if params:
            url = f"{url}?{urlencode(params)}"
        hdrs = {**(headers or {}), **self._auth_header(auth)}
        return await self._send("GET", url, headers=hdrs, timeout=timeout)

    async def post(
        self, url: str, *, json=None, data=None, headers=None, auth=None, timeout: float = 8.0
    ) -> BridgeResponse:
        import json as _json
        hdrs = dict(headers or {})
        body = None
        if json is not None:
            body = _json.dumps(json)
            hdrs.setdefault("Content-Type", "application/json")
        elif data:
            body = str(data)
        hdrs.update(self._auth_header(auth))
        return await self._send("POST", url, headers=hdrs, body=body, timeout=timeout)

    async def put(
        self, url: str, *, json=None, headers=None, auth=None, timeout: float = 8.0
    ) -> BridgeResponse:
        import json as _json
        hdrs = dict(headers or {})
        body = None
        if json is not None:
            body = _json.dumps(json)
            hdrs.setdefault("Content-Type", "application/json")
        hdrs.update(self._auth_header(auth))
        return await self._send("PUT", url, headers=hdrs, body=body, timeout=timeout)

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        pass


def make_http_client(config: dict) -> "httpx.AsyncClient | BridgeHttpClient":
    """
    Return the right HTTP client based on integration config.

    If config has a non-empty "bridge_device_id", returns BridgeHttpClient so
    requests are tunnelled through the designated ESP32 on the local LAN.
    Otherwise returns a plain httpx.AsyncClient for direct internet access.
    """
    device_id = (config.get("bridge_device_id") or "").strip()
    if not device_id:
        return httpx.AsyncClient()

    user_id = NEXORA_USER_ID or (config.get("bridge_user_id") or "").strip()
    if not user_id:
        raise ValueError(
            "bridge_device_id is set but NEXORA_USER_ID env var is missing. "
            "Set NEXORA_USER_ID to your Nexora account ID."
        )
    if not MQTT_BROKER:
        raise ValueError(
            "bridge_device_id is set but MQTT_HOST env var is missing."
        )
    return BridgeHttpClient(user_id, device_id)
