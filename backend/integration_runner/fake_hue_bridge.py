#!/usr/bin/env python3
"""
Fake Philips Hue Bridge — integration testing without real hardware.

Simulates the local Hue Bridge HTTP API so the real hue.py plugin runs against it
without any changes. State is in-memory; toggles, brightness, and colour all work.

Usage:
  python fake_hue_bridge.py            # listens on port 8766
  python fake_hue_bridge.py 9000       # custom port

Then add a Hue integration in Nexora:
  Bridge IP : 127.0.0.1:8766
  Username  : test-user   (any non-empty string works)

Requests are printed to stdout so you can see exactly what the plugin sends.
"""
import sys
import uvicorn
from fastapi import FastAPI, Request
from pydantic import BaseModel

app = FastAPI(title="Fake Hue Bridge")

# ── In-memory device state ────────────────────────────────────────────────────

_lights: dict[str, dict] = {
    "1": {
        "state": {"on": True,  "bri": 254, "hue": 14910, "sat": 144, "reachable": True},
        "name": "Living Room Bulb",
        "type": "Extended color light",
        "modelid": "LCT007",
    },
    "2": {
        "state": {"on": False, "bri": 128, "hue": 25600, "sat": 200, "reachable": True},
        "name": "Bedroom Strip",
        "type": "Color light",
        "modelid": "LST002",
    },
    "3": {
        "state": {"on": True,  "bri": 200, "reachable": True},
        "name": "Kitchen Plug",
        "type": "On/Off plug-in unit",
        "modelid": "LCA001",
    },
}


def _log(method: str, path: str, extra: str = ""):
    state_summary = "  ".join(
        f"{v['name']}: {'ON' if v['state']['on'] else 'OFF'}"
        for v in _lights.values()
    )
    tag = f"  [{extra}]" if extra else ""
    print(f"[hue-fake] {method:4} {path}{tag}")
    print(f"           states → {state_summary}")


# ── Hue Bridge API endpoints ──────────────────────────────────────────────────

@app.get("/api/{username}/config")
async def get_config(username: str, request: Request):
    _log("GET", request.url.path)
    return {
        "name": "Fake Hue Bridge",
        "bridgeid": "FAKEB00001234567",
        "mac": "00:17:88:00:00:00",
        "apiversion": "1.45.0",
        "swversion": "1945054080",
        "ipaddress": "127.0.0.1",
    }


@app.get("/api/{username}/lights")
async def get_lights(username: str, request: Request):
    _log("GET", request.url.path)
    return _lights


@app.get("/api/{username}/lights/{light_id}")
async def get_light(username: str, light_id: str, request: Request):
    _log("GET", request.url.path)
    if light_id not in _lights:
        return [{"error": {"type": 3, "address": f"/lights/{light_id}", "description": "resource not available"}}]
    return _lights[light_id]


class StateUpdate(BaseModel):
    on: bool | None = None
    bri: int | None = None
    hue: int | None = None
    sat: int | None = None
    ct: int | None = None
    alert: str | None = None
    effect: str | None = None
    transitiontime: int | None = None


@app.put("/api/{username}/lights/{light_id}/state")
async def set_state(username: str, light_id: str, update: StateUpdate, request: Request):
    if light_id not in _lights:
        return [{"error": {"type": 3, "address": f"/lights/{light_id}", "description": "resource not available"}}]

    light = _lights[light_id]
    results = []
    changes = []

    if update.on is not None:
        light["state"]["on"] = update.on
        results.append({"success": {f"/lights/{light_id}/state/on": update.on}})
        changes.append(f"on={update.on}")

    if update.bri is not None:
        light["state"]["bri"] = update.bri
        results.append({"success": {f"/lights/{light_id}/state/bri": update.bri}})
        changes.append(f"bri={update.bri}")

    if update.hue is not None:
        light["state"]["hue"] = update.hue
        changes.append(f"hue={update.hue}")

    if update.sat is not None:
        light["state"]["sat"] = update.sat
        changes.append(f"sat={update.sat}")

    _log("PUT", request.url.path, ", ".join(changes) if changes else "no changes")
    return results if results else [{"success": {}}]


# ── Entry point ───────────────────────────────────────────────────────────────

if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8766
    print(f"""
╔══════════════════════════════════════════════════════╗
║           Fake Philips Hue Bridge                    ║
║                                                      ║
║  Listening on  http://127.0.0.1:{port:<5}               ║
║                                                      ║
║  Add in Nexora → Integrations → Philips Hue:         ║
║    Bridge IP  :  127.0.0.1:{port:<5}                   ║
║    Username   :  test-user                           ║
║                                                      ║
║  Simulated lights:                                   ║
║    1 · Living Room Bulb  (Extended color light)      ║
║    2 · Bedroom Strip     (Color light)               ║
║    3 · Kitchen Plug      (On/Off plug-in unit)       ║
╚══════════════════════════════════════════════════════╝
""")
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning")
