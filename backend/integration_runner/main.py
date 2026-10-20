"""
Nexora Integration Runner
A plugin sidecar that loads integration plugins and exposes a unified REST API.
The Rust backend calls this service; adding a new integration = dropping a new plugin file in plugins/.
"""
import importlib
import inspect
import pkgutil
from pathlib import Path
from typing import Any

import httpx
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

from plugin_base import IntegrationPlugin

app = FastAPI(title="Nexora Integration Runner")
_plugins: dict[str, IntegrationPlugin] = {}


def _load_plugins():
    plugins_dir = Path(__file__).parent / "plugins"
    for mod_info in pkgutil.iter_modules([str(plugins_dir)]):
        if mod_info.name.startswith("_"):
            continue
        try:
            mod = importlib.import_module(f"plugins.{mod_info.name}")
            for _, cls in inspect.getmembers(mod, inspect.isclass):
                if issubclass(cls, IntegrationPlugin) and cls is not IntegrationPlugin:
                    instance = cls()
                    _plugins[instance.id] = instance
        except Exception as exc:
            print(f"[runner] failed to load plugin '{mod_info.name}': {exc}")


@app.on_event("startup")
async def startup():
    _load_plugins()
    print(f"[runner] loaded plugins: {list(_plugins.keys())}")


# ── Request/response models ───────────────────────────────────────────────────

class ConfigBody(BaseModel):
    config: dict[str, Any]


class StatesBody(BaseModel):
    config: dict[str, Any]
    device_ids: list[str]


class CommandBody(BaseModel):
    config: dict[str, Any]
    device_id: str
    command: str
    params: dict = {}


# ── Endpoints ─────────────────────────────────────────────────────────────────

def _plugin_info(p: IntegrationPlugin) -> dict[str, Any]:
    missing = p.missing_requirements()
    return {
        "id": p.id,
        "name": p.name,
        "description": p.description,
        "available": not missing,
        "unavailable_reason": (
            f"Needs the {', '.join(missing)} Python package on the integration runner"
            if missing else None
        ),
        "credentials_fields": [
            {
                "key": f.key,
                "label": f.label,
                "secret": f.secret,
                "placeholder": f.placeholder,
                "required": f.required,
            }
            for f in p.credentials_fields
        ],
    }


@app.get("/plugins")
async def list_plugins():
    return [_plugin_info(p) for p in _plugins.values()]


def _get(kind: str, config: dict[str, Any] | None = None) -> IntegrationPlugin:
    """Look up a plugin and reject requests it could only answer with a crash:
    an unknown kind, a missing optional library, or missing credentials."""
    plugin = _plugins.get(kind)
    if not plugin:
        raise HTTPException(404, f"Unknown integration '{kind}'")
    missing = plugin.missing_requirements()
    if missing:
        raise HTTPException(
            400,
            f"{plugin.name} isn't installed on this server "
            f"(missing Python package: {', '.join(missing)})",
        )
    if config is not None:
        fields = plugin.missing_fields(config)
        if fields:
            raise HTTPException(400, f"{fields[0].label} is required")
    return plugin


def _unexpected(plugin: IntegrationPlugin, e: Exception, action: str) -> HTTPException:
    """Turn an exception a plugin didn't anticipate into a message a user can act on."""
    if isinstance(e, httpx.HTTPStatusError) and e.response.status_code in (401, 403):
        return HTTPException(400, f"{plugin.name} rejected these credentials")
    if isinstance(e, httpx.TimeoutException):
        return HTTPException(502, f"{plugin.name} didn't respond in time — check the address and try again")
    if isinstance(e, httpx.TransportError):
        return HTTPException(502, f"Couldn't reach {plugin.name}: {str(e) or type(e).__name__}")
    print(f"[runner] {plugin.id} {action} failed: {type(e).__name__}: {e}")
    return HTTPException(500, f"{plugin.name} {action} failed: {str(e) or type(e).__name__}")


@app.post("/plugins/{kind}/validate")
async def validate(kind: str, body: ConfigBody):
    plugin = _get(kind, body.config)
    try:
        await plugin.validate(body.config)
        return {"ok": True}
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise _unexpected(plugin, e, "validation")


@app.post("/plugins/{kind}/devices")
async def list_devices(kind: str, body: ConfigBody):
    plugin = _get(kind, body.config)
    try:
        devices = await plugin.list_devices(body.config)
        return [
            {
                "external_id": d.external_id,
                "name": d.name,
                "device_type": d.device_type,
                "model": d.model,
            }
            for d in devices
        ]
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise _unexpected(plugin, e, "device discovery")


@app.post("/plugins/{kind}/states")
async def get_states(kind: str, body: StatesBody):
    plugin = _get(kind, body.config)
    try:
        return await plugin.get_states(body.config, body.device_ids)
    except Exception as e:
        raise _unexpected(plugin, e, "state fetch")


@app.post("/plugins/{kind}/command")
async def send_command(kind: str, body: CommandBody):
    plugin = _get(kind, body.config)
    try:
        await plugin.send_command(body.config, body.device_id, body.command, body.params)
        return {"ok": True}
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise _unexpected(plugin, e, "command")


if __name__ == "__main__":
    import uvicorn
    port = int(__import__("os").environ.get("INTEGRATION_RUNNER_PORT", "8765"))
    uvicorn.run("main:app", host="0.0.0.0", port=port, reload=False)
