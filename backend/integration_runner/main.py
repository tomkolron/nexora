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

@app.get("/plugins")
async def list_plugins():
    return [
        {
            "id": p.id,
            "name": p.name,
            "description": p.description,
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
        for p in _plugins.values()
    ]


def _get(kind: str) -> IntegrationPlugin:
    plugin = _plugins.get(kind)
    if not plugin:
        raise HTTPException(404, f"Plugin '{kind}' not found. Available: {list(_plugins.keys())}")
    return plugin


@app.post("/plugins/{kind}/validate")
async def validate(kind: str, body: ConfigBody):
    plugin = _get(kind)
    try:
        await plugin.validate(body.config)
        return {"ok": True}
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(500, f"Unexpected error: {e}")


@app.post("/plugins/{kind}/devices")
async def list_devices(kind: str, body: ConfigBody):
    plugin = _get(kind)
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
        raise HTTPException(500, f"Unexpected error: {e}")


@app.post("/plugins/{kind}/states")
async def get_states(kind: str, body: StatesBody):
    plugin = _get(kind)
    try:
        return await plugin.get_states(body.config, body.device_ids)
    except Exception as e:
        raise HTTPException(500, f"State fetch error: {e}")


@app.post("/plugins/{kind}/command")
async def send_command(kind: str, body: CommandBody):
    plugin = _get(kind)
    try:
        await plugin.send_command(body.config, body.device_id, body.command, body.params)
        return {"ok": True}
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(500, f"Command error: {e}")


if __name__ == "__main__":
    import uvicorn
    port = int(__import__("os").environ.get("INTEGRATION_RUNNER_PORT", "8765"))
    uvicorn.run("main:app", host="0.0.0.0", port=port, reload=False)
