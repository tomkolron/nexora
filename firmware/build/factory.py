#!/usr/bin/env python3
"""Flash, register and label units of a product, one after another.

For each board plugged in over USB:
  1. read its MAC (the unit's serial),
  2. flash the model's factory firmware (erasing everything, so it boots
     straight into Bluetooth setup),
  3. register it with the server, which returns its one-time setup code,
  4. write its QR label (SVG) and a line in labels.csv.

Scanning the label opens https://<server>/setup?c=<code>, which adds the unit
to the scanner's home and sends it Wi-Fi over Bluetooth.

Usage:
  NEXORA_FACTORY_TOKEN=... ./factory.py --model smart_socket
  ./factory.py --model smart_dimmer --server http://localhost:8080 --out labels/
  ./factory.py --model smart_socket --register-only --mac AA:BB:CC:DD:EE:FF

Needs PlatformIO (pio) and `pip install segno` for the QR codes. The token is
the server's NEXORA_FACTORY_TOKEN.
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import glob
import json
import os
import re
import shutil
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path

FW_DIR = Path(__file__).resolve().parent.parent
REPO = FW_DIR.parent
CATALOG = REPO / "backend" / "src" / "products" / "products.json"
BOARDS = REPO / "backend" / "src" / "ota" / "boards.json"
DEFAULT_SERVER = "https://mqtt.trackbudget.app/api"


def die(msg: str) -> None:
    print(f"[factory] ✗ {msg}", file=sys.stderr)
    sys.exit(1)


def load_model(model_id: str) -> tuple[dict, dict]:
    models = json.loads(CATALOG.read_text())["models"]
    model = next((m for m in models if m["id"] == model_id), None)
    if model is None:
        die(f"unknown model {model_id!r}; known: {', '.join(m['id'] for m in models)}")
    boards = json.loads(BOARDS.read_text())["boards"]
    board = next((b for b in boards if b["id"] == model["board"]), None)
    if board is None:
        die(f"model {model_id} uses unknown board {model['board']!r}")
    return model, board


def find_pio() -> str:
    pio = os.environ.get("NEXORA_PIO") or shutil.which("pio") or str(Path.home() / ".local/bin/pio")
    if not Path(pio).exists() and not shutil.which(pio):
        die("pio not found — install PlatformIO or set NEXORA_PIO")
    return pio


def esptool_cmd() -> list[str]:
    bundled = Path.home() / ".platformio/packages/tool-esptoolpy/esptool.py"
    if bundled.exists():
        return [sys.executable, str(bundled)]
    for name in ("esptool.py", "esptool"):
        if shutil.which(name):
            return [name]
    die("esptool not found — run `pio run` once, or pip install esptool")
    raise AssertionError


def build(pio: str, env: str) -> Path:
    # Units we sell only accept firmware we signed (product.cpp won't compile
    # without the key either); say so before a long build, not after.
    if not (FW_DIR / "keys" / "ota_public_key.h").exists():
        die("firmware/keys/ota_public_key.h is missing: product firmware must verify OTA signatures "
            "(copy the production key, or run scripts/gen_ota_keys.sh for a test batch)")
    print(f"[factory] building {env}…")
    subprocess.run([pio, "run", "-e", env, "--project-dir", str(FW_DIR)], check=True)
    out = Path(os.environ.get("PLATFORMIO_BUILD_DIR", FW_DIR / ".pio" / "build")) / env
    for part in ("bootloader.bin", "partitions.bin", "firmware.bin"):
        if not (out / part).exists():
            die(f"{part} missing from {out}")
    return out


def find_port() -> str | None:
    patterns = ["/dev/tty.usbmodem*", "/dev/tty.usbserial*"] if sys.platform == "darwin" else ["/dev/ttyACM*", "/dev/ttyUSB*"]
    ports = sorted(p for pat in patterns for p in glob.glob(pat))
    return ports[0] if ports else None


def read_mac(esptool: list[str], chip: str, port: str) -> str:
    out = subprocess.run(
        [*esptool, "--chip", chip, "--port", port, "read_mac"],
        check=True, capture_output=True, text=True,
    ).stdout
    match = re.search(r"MAC:\s*([0-9a-fA-F:]{17})", out)
    if not match:
        die(f"couldn't read the MAC:\n{out}")
    return match.group(1).upper()


def flash(esptool: list[str], board: dict, port: str, images: Path) -> None:
    o = board["offsets"]
    subprocess.run(
        [
            *esptool, "--chip", board["chip"], "--port", port, "--baud", str(board.get("flashBaud", 460800)),
            "--before", "default_reset", "--after", "hard_reset",
            "write_flash", "--erase-all", "--flash_mode", "dio", "--flash_freq", "80m", "--flash_size", "detect",
            o["bootloader"], str(images / "bootloader.bin"),
            o["partitions"], str(images / "partitions.bin"),
            o["app"], str(images / "firmware.bin"),
        ],
        check=True,
    )


def register(server: str, token: str, model: str, mac: str, force: bool) -> dict:
    req = urllib.request.Request(
        f"{server.rstrip('/')}/factory/units",
        data=json.dumps({"model": model, "mac": mac, "force": force}).encode(),
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return json.load(resp)
    except urllib.error.HTTPError as e:
        body = e.read().decode(errors="replace")
        if e.code == 404:
            die("the server has factory registration off — set NEXORA_FACTORY_TOKEN there")
        if e.code == 401:
            die("the server rejected the factory token")
        die(f"registration failed ({e.code}): {body}")
    raise AssertionError


def label_svg(unit: dict) -> str:
    """A 50 × 24 mm label: QR on the left, product, setup code and serial on the right."""
    try:
        import segno
    except ImportError:
        die("pip install segno (QR codes for the labels)")
    qr = segno.make_qr(unit["setup_url"], error="m")
    rows = list(qr.matrix)
    n = len(rows)
    quiet = 2
    size_mm = 20.0
    cell = size_mm / (n + 2 * quiet)
    rects = "".join(
        f'<rect x="{2 + (x + quiet) * cell:.3f}" y="{2 + (y + quiet) * cell:.3f}" width="{cell:.3f}" height="{cell:.3f}"/>'
        for y, row in enumerate(rows)
        for x, bit in enumerate(row)
        if bit
    )
    text_x = 2 + size_mm + 1.5
    esc = lambda s: s.replace("&", "&amp;").replace("<", "&lt;")  # noqa: E731
    return f"""<svg xmlns="http://www.w3.org/2000/svg" width="50mm" height="24mm" viewBox="0 0 50 24">
  <rect width="50" height="24" fill="#fff"/>
  <g fill="#000" shape-rendering="crispEdges">{rects}</g>
  <g font-family="Helvetica, Arial, sans-serif" fill="#000">
    <text x="{text_x}" y="6" font-size="2.3" font-weight="700">{esc(unit["name"])}</text>
    <text x="{text_x}" y="10" font-size="1.8">Scan to set up</text>
    <text x="{text_x}" y="15" font-size="1.6" fill="#444">Setup code</text>
    <text x="{text_x}" y="17.6" font-size="2" font-family="Menlo, Consolas, monospace" font-weight="700">{esc(unit["code"])}</text>
    <text x="{text_x}" y="21.5" font-size="1.4" fill="#666">S/N {esc(unit["serial"])}</text>
  </g>
</svg>
"""


def save(unit: dict, out: Path) -> Path:
    out.mkdir(parents=True, exist_ok=True)
    label = out / f"{unit['serial']}.svg"
    label.write_text(label_svg(unit))
    sheet = out / "labels.csv"
    new = not sheet.exists()
    with sheet.open("a", newline="") as f:
        w = csv.writer(f)
        if new:
            w.writerow(["registered_at", "serial", "model", "code", "setup_url", "ble_name", "label"])
        w.writerow([dt.datetime.now().isoformat(timespec="seconds"), unit["serial"], unit["model"],
                    unit["code"], unit["setup_url"], unit["ble_name"], label.name])
    return label


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--model", required=True, help="smart_socket, smart_dimmer, … (backend/src/products/products.json)")
    ap.add_argument("--server", default=os.environ.get("NEXORA_SERVER", DEFAULT_SERVER), help=f"API base URL (default {DEFAULT_SERVER})")
    ap.add_argument("--token", default=os.environ.get("NEXORA_FACTORY_TOKEN"), help="factory token (or NEXORA_FACTORY_TOKEN)")
    ap.add_argument("--out", type=Path, default=Path("labels"), help="where labels and labels.csv go (default ./labels)")
    ap.add_argument("--port", help="serial port; the first USB serial port if omitted")
    ap.add_argument("--register-only", action="store_true", help="skip building and flashing; register --mac and print its label")
    ap.add_argument("--mac", help="with --register-only: the unit's MAC")
    ap.add_argument("--force", action="store_true", help="take back a unit that's still in a customer's home (refurbished returns)")
    args = ap.parse_args()

    model, board = load_model(args.model)
    if not args.token:
        die("no factory token — pass --token or set NEXORA_FACTORY_TOKEN")

    if args.register_only:
        if not args.mac:
            die("--register-only needs --mac")
        unit = register(args.server, args.token, model["id"], args.mac, args.force)
        print(f"[factory] ✓ {unit['serial']}  code {unit['code']}  label {save(unit, args.out)}")
        return

    pio = find_pio()
    esptool = esptool_cmd()
    images = build(pio, model["pioEnv"])
    print(f"\n[factory] ready: {model['name']} ({model['id']}). Ctrl+C to stop.\n")
    done = 0
    while True:
        input(f"  Board {done + 1}: connect it over USB, then press Enter… ")
        port = args.port or find_port()
        if not port:
            print("[factory] ✗ no USB serial port found (use --port)", file=sys.stderr)
            continue
        try:
            mac = read_mac(esptool, board["chip"], port)
            print(f"[factory] {port}: MAC {mac}")
            flash(esptool, board, port, images)
        except subprocess.CalledProcessError as e:
            print(f"[factory] ✗ flashing failed ({e}); nothing was registered. Try again.", file=sys.stderr)
            continue
        unit = register(args.server, args.token, model["id"], mac, args.force)
        label = save(unit, args.out)
        done += 1
        print(f"[factory] ✓ {unit['serial']}  code {unit['code']}  label {label}  ({done} done)\n")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print()
