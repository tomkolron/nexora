#!/usr/bin/env python3
"""
Nexora batch flash — build and flash firmware to ESP32 boards.

── Generic mode (recommended) ────────────────────────────────────────────────
Build ONE blank binary with no identity baked in, then flash it to any number
of boards. Assign each board's identity (Device ID, MQTT creds, Wi-Fi) later
via BLE provisioning from the Nexora app.

  python flash_batch.py --generic --broker iot.trackbudget.app
  python flash_batch.py --generic --broker iot.trackbudget.app --no-tls --mqtt-port 1883

The script loops, flashing the same binary board by board, until you press Ctrl+C.

── Per-device mode ────────────────────────────────────────────────────────────
Build a separate binary for each device (identity baked in; only Wi-Fi is
provisioned via BLE). Requires a devices.json:

  python flash_batch.py --devices devices.json [--env c3_supermini] [--build-only]

devices.json format:
[
  {
    "deviceId":           "abc123",
    "userId":             "user456",
    "mqttSecret":         "secret",
    "broker":             "iot.trackbudget.app",
    "mqttPort":           8883,
    "mqttTls":            true,
    "statusLedPin":       8,
    "statusLedActiveLow": true,
    "label":              "Living Room"   // optional human label for prompts
  }
]
"""
import argparse, fcntl, glob, hashlib, json, os, shutil, subprocess, sys, time

BUILD_SCRIPT = os.path.join(os.path.dirname(__file__), "build_local.py")
FW_DIR       = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PIO          = os.environ.get("NEXORA_PIO") or shutil.which("pio") or os.path.expanduser("~/.local/bin/pio")
PYTHON       = os.environ.get("NEXORA_PYTHON") or sys.executable


# ── Helpers ───────────────────────────────────────────────────────────────────

def find_port():
    """Auto-detect the first connected ESP32-like USB serial port."""
    if sys.platform == "darwin":
        candidates = glob.glob("/dev/tty.usbmodem*") + glob.glob("/dev/tty.usbserial*")
    else:
        candidates = glob.glob("/dev/ttyACM*") + glob.glob("/dev/ttyUSB*")
    return candidates[0] if candidates else None


def find_esptool():
    """Locate esptool: prefer PlatformIO's bundled copy, fall back to system."""
    pio_esptool = os.path.expanduser("~/.platformio/packages/tool-esptoolpy/esptool.py")
    if os.path.exists(pio_esptool):
        return [sys.executable, pio_esptool]
    esptool = shutil.which("esptool.py") or shutil.which("esptool")
    if esptool:
        return [esptool]
    return None


def pio_build_dir(env):
    build_base = os.environ.get("PLATFORMIO_BUILD_DIR",
                                os.path.join(FW_DIR, ".pio", "build"))
    return os.path.join(build_base, env)


# ── Build ─────────────────────────────────────────────────────────────────────

def build_device(device, env, out_dir, generic=False):
    """Compile BLE-provisioning firmware for one device (or a generic blank).

    generic=True: omit all identity fields so one binary can be flashed to any
    board. The operator assigns identity later via BLE provisioning.

    Returns the path to the .bin, or raises on failure.
    """
    label = device.get("label", device.get("deviceId", "generic"))
    print(f"\n[batch] ── Building firmware for: {label} ──")

    os.makedirs(out_dir, exist_ok=True)
    cfg = {
        "wifiSsid":            "",    # always empty — BLE provisioning sets this
        "wifiPass":            "",
        "broker":              device.get("broker", "iot.trackbudget.app"),
        "mqttPort":            device.get("mqttPort", 8883),
        # In generic mode, identity fields are left blank so the device enters BLE
        # provisioning regardless of NVS state.  In per-device mode they're baked
        # in as a fallback for devices that had WiFi provisioned with old firmware.
        "userId":              "" if generic else device.get("userId", ""),
        "mqttSecret":          "" if generic else device.get("mqttSecret", ""),
        "deviceId":            "" if generic else device.get("deviceId", ""),
        "fwVersion":           device.get("fwVersion", "0.1.0"),
        "mqttTls":             device.get("mqttTls", True),
        "statusLedPin":        device.get("statusLedPin", 8),
        "statusLedActiveLow":  device.get("statusLedActiveLow", True),
        "components":          device.get("components", []),
    }

    cfg_path = os.path.join(out_dir, "config.json")
    with open(cfg_path, "w") as f:
        json.dump(cfg, f, indent=2)

    result = subprocess.run(
        [PYTHON, BUILD_SCRIPT, "--config", cfg_path, "--out", out_dir, "--env", env],
        cwd=FW_DIR,
    )
    if result.returncode != 0:
        raise RuntimeError(f"build failed for {label} (exit {result.returncode})")

    src = os.path.join(out_dir, "firmware.bin")
    if not os.path.exists(src):
        raise RuntimeError(f"build succeeded but firmware.bin not found in {out_dir}")

    # Rename to device-specific name so subsequent builds don't overwrite it.
    did = device.get("deviceId", "generic")
    dst = os.path.join(out_dir, f"{did}.bin")
    shutil.copy(src, dst)

    size = os.path.getsize(dst)
    sha  = hashlib.sha256(open(dst, "rb").read()).hexdigest()[:16]
    print(f"[batch] ✓ {label}: {size // 1024} KiB  sha256={sha}…")
    return dst


# ── Flash ─────────────────────────────────────────────────────────────────────

def flash_device(bin_path, device, env, port, generic=False):
    """Flash a pre-built .bin to the ESP32 at `port` using esptool.

    generic=True adds --erase-all so NVS is wiped, ensuring the device enters
    BLE provisioning on first boot regardless of any leftover NVS from a previous firmware.
    """
    label = device.get("label") or device.get("deviceId", "unknown")
    print(f"\n[batch] ── Flashing: {label} → {port} ──")

    esptool = find_esptool()
    if not esptool:
        print("[batch] esptool not found; falling back to pio upload")
        _pio_upload(bin_path, env, port)
        return

    build_dir = pio_build_dir(env)
    bootloader = os.path.join(build_dir, "bootloader.bin")
    partitions = os.path.join(build_dir, "partitions.bin")

    if not os.path.exists(bootloader) or not os.path.exists(partitions):
        print("[batch] bootloader/partitions not found in pio build dir; using pio upload")
        _pio_upload(bin_path, env, port)
        return

    # chip argument: esp32c3 for C3 Supermini; esp32 for classic Xtensa boards.
    chip = "esp32c3" if "c3" in env else "esp32"
    write_flash_args = ["--flash_mode", "dio", "--flash_freq", "80m", "--flash_size", "detect"]
    if generic:
        # Erase entire flash before writing so NVS from any previous firmware is gone.
        # Without this, a device with old credentials would skip BLE provisioning.
        write_flash_args = ["--erase-all"] + write_flash_args

    cmd = esptool + [
        "--chip", chip,
        "--port", port,
        "--baud", "460800",
        "--before", "default_reset",
        "--after", "hard_reset",
        "write_flash",
        *write_flash_args,
        "0x0",     bootloader,
        "0x8000",  partitions,
        "0x10000", bin_path,
    ]
    print("[batch] " + " ".join(cmd))
    result = subprocess.run(cmd)
    if result.returncode != 0:
        raise RuntimeError(f"esptool failed for {label} (exit {result.returncode})")
    print(f"[batch] ✓ {label} flashed")


def _pio_upload(bin_path, env, port):
    """Fallback: use PlatformIO to upload (re-compiles if sketch changed)."""
    env_vars = dict(os.environ)
    env_vars["PLATFORMIO_UPLOAD_PORT"] = port
    result = subprocess.run(
        [PIO, "run", "-e", env, "-t", "upload"],
        cwd=FW_DIR,
        env=env_vars,
    )
    if result.returncode != 0:
        raise RuntimeError(f"pio upload failed (exit {result.returncode})")


# ── Entry ─────────────────────────────────────────────────────────────────────

def main():
    ap = argparse.ArgumentParser(description="Build + flash Nexora factory firmware for multiple devices")
    ap.add_argument("--devices", default=None,
                    help="JSON file listing devices (required for per-device mode; optional for --generic)")
    ap.add_argument("--env",    default="c3_supermini", help="PlatformIO environment (default: c3_supermini)")
    ap.add_argument("--out",    default="/tmp/nexora_flash", help="Directory for built firmware binaries")
    ap.add_argument("--port",   default=None, help="Serial port; auto-detected if omitted")
    ap.add_argument("--build-only", action="store_true", help="Build firmware but skip flashing")
    ap.add_argument("--generic", action="store_true",
                    help="Build ONE blank binary with no identity baked in. "
                         "Operator assigns device ID + MQTT creds via BLE provisioning later. "
                         "Does not require --devices.")
    # Generic-mode hardware config (ignored when --devices is supplied)
    ap.add_argument("--broker",              default="iot.trackbudget.app")
    ap.add_argument("--mqtt-port",           default=8883, type=int)
    ap.add_argument("--no-tls",              action="store_true", help="Disable MQTT TLS")
    ap.add_argument("--status-led-pin",      default=8, type=int)
    ap.add_argument("--status-led-active-low", action="store_true", default=True)
    args = ap.parse_args()

    if not args.generic and not args.devices:
        ap.error("--devices is required in per-device mode (or use --generic)")

    # ── Phase 1: build firmware ───────────────────────────────────────────────

    if args.generic:
        # Pull hardware config from --devices[0] if supplied, otherwise from flags.
        if args.devices:
            first = json.load(open(args.devices))[0]
            hw = {
                "broker":              first.get("broker",              args.broker),
                "mqttPort":            first.get("mqttPort",            args.mqtt_port),
                "mqttTls":             first.get("mqttTls",             not args.no_tls),
                "statusLedPin":        first.get("statusLedPin",        args.status_led_pin),
                "statusLedActiveLow":  first.get("statusLedActiveLow",  args.status_led_active_low),
            }
        else:
            hw = {
                "broker":             args.broker,
                "mqttPort":           args.mqtt_port,
                "mqttTls":            not args.no_tls,
                "statusLedPin":       args.status_led_pin,
                "statusLedActiveLow": args.status_led_active_low,
            }

        out = os.path.join(args.out, "generic")
        try:
            bin_path = build_device(hw, args.env, out, generic=True)
        except RuntimeError as e:
            print(f"[batch] ✗ {e}", file=sys.stderr)
            sys.exit(1)

        print(f"\n[batch] Generic binary ready: {bin_path}")

        if args.build_only:
            print("[batch] --build-only: done")
            return

        # Flash the same binary to boards one at a time. No count limit — press Ctrl+C when done.
        print("\n[batch] Ready to flash. Press Ctrl+C at any time to stop.\n")
        n = 0
        failed = 0
        try:
            while True:
                n += 1
                print(f"{'='*60}")
                print(f"  Board {n}")
                print(f"  Firmware: {bin_path}")
                print(f"{'='*60}")
                input("\n  Connect the ESP32 via USB, then press Enter to flash… ")
                port = args.port or find_port()
                if not port:
                    print("[batch] ✗ No USB serial port found (use --port to specify one)", file=sys.stderr)
                    failed += 1
                    continue
                print(f"[batch] Using port: {port}")
                try:
                    flash_device(bin_path, {"label": f"Board {n}"}, args.env, port, generic=True)
                    input(f"\n  ✓ Board {n} done! Unplug and set aside. Press Enter to continue… ")
                except RuntimeError as e:
                    print(f"[batch] ✗ {e}", file=sys.stderr)
                    failed += 1
        except KeyboardInterrupt:
            print(f"\n\n[batch] Stopped. {n - failed}/{n} board(s) flashed successfully.")

        print("""
Next steps:
  1. Install boards near their components and power them on.
  2. Open the Nexora app → Provision page.
  3. For each board: connect via BLE, fill in Wi-Fi + Device ID + MQTT creds, provision.
  4. Boards come online. Add components + Build & Deploy via the app (OTA).
  Note: credentials are saved to NVS and survive OTA reflashes — no re-provisioning needed.
""")
        return

    # ── Per-device mode ───────────────────────────────────────────────────────
    devices = json.load(open(args.devices))
    print(f"[batch] {len(devices)} device(s) to process")

    built = []
    for dev in devices:
        out = os.path.join(args.out, dev["deviceId"])
        try:
            bin_path = build_device(dev, args.env, out)
            built.append((dev, bin_path))
        except RuntimeError as e:
            print(f"[batch] ✗ {e} — skipping this device", file=sys.stderr)

    print(f"\n[batch] Built {len(built)}/{len(devices)} firmware(s)")

    if args.build_only:
        print("[batch] --build-only: skipping flash step")
        for dev, path in built:
            print(f"  {dev.get('label', dev['deviceId'])}: {path}")
        return

    # ── Phase 2: flash each device ───────────────────────────────────────────
    failed = []
    for i, (dev, bin_path) in enumerate(built):
        label = dev.get("label", dev["deviceId"])
        print(f"\n{'='*60}")
        print(f"  Device {i+1}/{len(built)}: {label}")
        print(f"  Firmware: {bin_path}")
        print(f"{'='*60}")
        input("\n  Connect the ESP32 via USB, then press Enter to flash… ")

        port = args.port or find_port()
        if not port:
            print("[batch] ✗ No USB serial port found — skipping (use --port to specify one)", file=sys.stderr)
            failed.append(label)
            continue

        print(f"[batch] Using port: {port}")
        try:
            flash_device(bin_path, dev, args.env, port)
        except RuntimeError as e:
            print(f"[batch] ✗ {e}", file=sys.stderr)
            failed.append(label)
            continue

        input(f"\n  ✓ Done! Unplug {label} and set it aside. Press Enter to continue… ")

    # ── Summary ──────────────────────────────────────────────────────────────
    print(f"\n{'='*60}")
    print(f"[batch] Complete: {len(built) - len(failed)}/{len(built)} device(s) flashed")
    if failed:
        print("[batch] Failed:")
        for f in failed:
            print(f"  • {f}")
    print("""
Next steps:
  1. Install devices around the house (near their components).
  2. Power each one on — the LED blinks fast in BLE provisioning mode.
  3. Open the Nexora app → Provision page.
  4. Connect to each device via BLE and push Wi-Fi + Device ID + MQTT creds.
  5. Devices come online. Add components + Build & Deploy via the app (OTA).
""")


if __name__ == "__main__":
    main()
