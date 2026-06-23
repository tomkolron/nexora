#!/usr/bin/env python3
"""
Nexora LAN Protocol Test Tool

Tests the nexora-lan/1 UDP protocol against ESP32 devices on the local network.
Use this to validate firmware-side implementation before wiring up the mobile app.

Usage:
  # Discover all Nexora devices on the network
  python3 tools/lan_test.py discover --uid <user_id> --secret <mqtt_secret>

  # Send a command to a device
  python3 tools/lan_test.py cmd --uid <user_id> --secret <mqtt_secret> --did <device_id> --key led_cmd --payload 1

  # Ping a device
  python3 tools/lan_test.py ping --uid <user_id> --secret <mqtt_secret> --did <device_id> --ip <device_ip>

  # Listen for all LAN traffic (passive sniffer)
  python3 tools/lan_test.py listen

  # Interactive mode: discover then control
  python3 tools/lan_test.py interactive --uid <user_id> --secret <mqtt_secret>

Credentials:
  --uid and --secret come from the /users/me API response (user.id and user.mqtt_secret).
  You can also set NEXORA_UID and NEXORA_SECRET environment variables.

No external dependencies -- uses only Python stdlib.
"""

import argparse
import base64
import hashlib
import hmac
import json
import os
import socket
import struct
import sys
import time
import uuid

PORT = 51999
TIMEOUT = 2.0          # seconds to wait for responses
RETRY_COUNT = 3
RETRY_INTERVAL = 0.15  # seconds between retries


# ── Key Derivation ────────────────────────────────────────────────────────────

def hkdf_sha256(ikm: bytes, info: bytes, length: int = 32, salt: bytes = b"") -> bytes:
    """HKDF-SHA256 (RFC 5869). Extract-then-Expand."""
    # Extract
    if not salt:
        salt = b"\x00" * 32
    prk = hmac.new(salt, ikm, hashlib.sha256).digest()

    # Expand
    t = b""
    okm = b""
    for i in range(1, (length + 31) // 32 + 1):
        t = hmac.new(prk, t + info + bytes([i]), hashlib.sha256).digest()
        okm += t
    return okm[:length]


def derive_device_key(mqtt_secret: str, device_id: str) -> bytes:
    """Derive a per-device symmetric key from the user's mqtt_secret."""
    return hkdf_sha256(
        ikm=mqtt_secret.encode("utf-8"),
        info=device_id.encode("utf-8"),
        length=32,
    )


# ── Message Construction ──────────────────────────────────────────────────────

def make_mac(key: bytes, msg: dict) -> str:
    """HMAC-SHA256 over a fixed field concatenation: v|t|did|uid|id|ts|body_json.
    Both sides (Python + ESP32) must produce identical strings.
    Body is serialized compact with NO key sorting (matches ArduinoJson)."""
    body_json = json.dumps(msg.get("body", {}), separators=(",", ":"), sort_keys=False)
    payload = f'{msg.get("v",1)}|{msg.get("t","")}|{msg.get("did","")}|{msg.get("uid","")}|{msg.get("id","")}|{msg.get("ts",0)}|{body_json}'
    sig = hmac.new(key, payload.encode("utf-8"), hashlib.sha256).digest()
    return base64.b64encode(sig).decode("ascii")


def verify_mac(key: bytes, msg: dict) -> bool:
    """Verify the HMAC on an incoming message."""
    expected = msg.get("mac", "")
    computed = make_mac(key, msg)
    return hmac.compare_digest(expected, computed)


def build_message(msg_type: str, uid: str, did: str, body: dict, key: bytes | None = None) -> bytes:
    """Build a nexora-lan/1 datagram."""
    msg = {
        "v": 1,
        "t": msg_type,
        "uid": uid,
        "did": did,
        "id": uuid.uuid4().hex[:16],
        "ts": int(time.time()),
        "body": body,
    }
    if key is not None:
        msg["mac"] = make_mac(key, msg)
    return json.dumps(msg, separators=(",", ":")).encode("utf-8")


# ── Network ───────────────────────────────────────────────────────────────────

def create_socket(timeout: float = TIMEOUT) -> socket.socket:
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.settimeout(timeout)
    return sock


def send_and_receive(sock: socket.socket, data: bytes, addr: tuple, expect_type: str | None = None, timeout: float = TIMEOUT) -> list[dict]:
    """Send a datagram and collect responses until timeout."""
    responses = []
    sock.sendto(data, addr)
    deadline = time.time() + timeout
    while True:
        remaining = deadline - time.time()
        if remaining <= 0:
            break
        sock.settimeout(remaining)
        try:
            raw, sender = sock.recvfrom(2048)
            try:
                msg = json.loads(raw.decode("utf-8"))
                msg["_from"] = f"{sender[0]}:{sender[1]}"
                if expect_type is None or msg.get("t") == expect_type:
                    responses.append(msg)
            except (json.JSONDecodeError, UnicodeDecodeError):
                pass
        except socket.timeout:
            break
    return responses


def send_with_retry(sock: socket.socket, data: bytes, addr: tuple, expect_type: str, key: bytes | None = None) -> dict | None:
    """Send a datagram with retries, return first matching response."""
    for attempt in range(RETRY_COUNT):
        sock.sendto(data, addr)
        deadline = time.time() + RETRY_INTERVAL
        while True:
            remaining = deadline - time.time()
            if remaining <= 0:
                break
            sock.settimeout(remaining)
            try:
                raw, sender = sock.recvfrom(2048)
                msg = json.loads(raw.decode("utf-8"))
                if msg.get("t") == expect_type:
                    if key and not verify_mac(key, msg):
                        print(f"  WARNING: invalid MAC on response from {sender[0]}")
                        continue
                    msg["_from"] = f"{sender[0]}:{sender[1]}"
                    return msg
            except (socket.timeout, json.JSONDecodeError, UnicodeDecodeError):
                pass
        if attempt < RETRY_COUNT - 1:
            print(f"  retry {attempt + 2}/{RETRY_COUNT}...")
    return None


# ── Commands ──────────────────────────────────────────────────────────────────

def cmd_discover(uid: str, secret: str, **_):
    """Broadcast DISCOVER and list all responding devices."""
    print(f"Broadcasting DISCOVER on port {PORT}...")
    print(f"User ID: {uid[:8]}...\n")

    sock = create_socket(timeout=3.0)
    data = build_message("DISCOVER", uid, "", {})
    responses = send_and_receive(sock, data, ("255.255.255.255", PORT), expect_type="ANNOUNCE", timeout=3.0)
    sock.close()

    if not responses:
        print("No devices found. Make sure:")
        print("  - ESP32 is running NexoraLan firmware")
        print("  - ESP32 is on the same WiFi network")
        print("  - Your firewall allows UDP port 51999")
        return []

    print(f"Found {len(responses)} device(s):\n")
    devices = []
    for r in responses:
        body = r.get("body", {})
        did = r.get("did", "?")
        ip = body.get("ip", r.get("_from", "?").split(":")[0])
        print(f"  Device: {did[:8]}...")
        print(f"  IP:     {ip}:{body.get('port', PORT)}")
        print(f"  Name:   {body.get('name', '?')}")
        print(f"  FW:     {body.get('fw', '?')}")
        print(f"  Caps:   {body.get('caps', '?')}")
        print(f"  Proto:  {body.get('proto', '?')}")
        print()
        devices.append({"did": did, "ip": ip, "port": body.get("port", PORT), "name": body.get("name", "?"), "caps": body.get("caps", "")})
    return devices


def cmd_cmd(uid: str, secret: str, did: str, ip: str, key_name: str, payload: str, **_):
    """Send a CMD to a device and wait for ACK + STATE."""
    device_key = derive_device_key(secret, did)
    print(f"Sending CMD to {did[:8]}... at {ip}:{PORT}")
    print(f"  key:     {key_name}")
    print(f"  payload: {payload}")
    print()

    sock = create_socket()
    data = build_message("CMD", uid, did, {"key": key_name, "payload": payload}, key=device_key)

    print(f"  datagram size: {len(data)} bytes")

    # Wait for ACK
    ack = send_with_retry(sock, data, (ip, PORT), "ACK", key=device_key)
    if ack:
        ok = ack.get("body", {}).get("ok", False)
        err = ack.get("body", {}).get("err")
        print(f"  ACK: ok={ok}" + (f", err={err}" if err else ""))
    else:
        print("  No ACK received (device may be offline or HMAC mismatch)")
        sock.close()
        return

    # Also collect STATE if it arrives shortly after
    try:
        sock.settimeout(0.5)
        while True:
            raw, sender = sock.recvfrom(2048)
            msg = json.loads(raw.decode("utf-8"))
            if msg.get("t") == "STATE":
                if verify_mac(device_key, msg):
                    entries = msg.get("body", {}).get("entries", {})
                    print(f"  STATE: {json.dumps(entries, indent=2)}")
                else:
                    print(f"  STATE received but MAC invalid")
                break
    except (socket.timeout, json.JSONDecodeError):
        pass

    sock.close()


def cmd_ping(uid: str, secret: str, did: str, ip: str, **_):
    """Ping a device and measure round-trip time."""
    device_key = derive_device_key(secret, did)
    print(f"Pinging {did[:8]}... at {ip}:{PORT}")

    sock = create_socket()
    data = build_message("PING", uid, did, {}, key=device_key)

    start = time.monotonic()
    pong = send_with_retry(sock, data, (ip, PORT), "PONG", key=device_key)
    elapsed = (time.monotonic() - start) * 1000

    if pong:
        body = pong.get("body", {})
        mac_ok = verify_mac(device_key, pong)
        print(f"  PONG: fw={body.get('fw', '?')}, uptime={body.get('uptime', '?')}s")
        print(f"  RTT:  {elapsed:.1f}ms")
        print(f"  MAC:  {'valid' if mac_ok else 'INVALID'}")
    else:
        print("  No response (device offline or unreachable)")

    sock.close()


def cmd_listen(**_):
    """Passively listen for all nexora-lan traffic on port 51999."""
    print(f"Listening on UDP port {PORT} (Ctrl+C to stop)...\n")

    sock = create_socket(timeout=None)
    try:
        sock.bind(("", PORT))
    except OSError as e:
        print(f"ERROR: Cannot bind to port {PORT}: {e}")
        print("  Another process may be using this port.")
        sys.exit(1)

    try:
        while True:
            raw, sender = sock.recvfrom(2048)
            ts = time.strftime("%H:%M:%S")
            try:
                msg = json.loads(raw.decode("utf-8"))
                msg_type = msg.get("t", "?")
                did = msg.get("did", "")[:8]
                body = json.dumps(msg.get("body", {}))
                print(f"[{ts}] {sender[0]}:{sender[1]} -> {msg_type} did={did}... body={body}")
            except (json.JSONDecodeError, UnicodeDecodeError):
                print(f"[{ts}] {sender[0]}:{sender[1]} -> (non-JSON, {len(raw)} bytes)")
    except KeyboardInterrupt:
        print("\nStopped.")
    finally:
        sock.close()


def cmd_interactive(uid: str, secret: str, **_):
    """Discover devices, then interactively send commands."""
    devices = cmd_discover(uid, secret)
    if not devices:
        return

    print("=" * 50)
    print("Interactive mode. Commands:")
    print("  cmd <index> <key> <payload>   - send command")
    print("  ping <index>                  - ping device")
    print("  discover                      - re-scan")
    print("  quit                          - exit")
    print()
    print("Devices:")
    for i, d in enumerate(devices):
        print(f"  [{i}] {d['name']} ({d['did'][:8]}...) at {d['ip']}")
    print()

    while True:
        try:
            line = input("nexora> ").strip()
        except (EOFError, KeyboardInterrupt):
            print()
            break

        if not line:
            continue

        parts = line.split()
        verb = parts[0].lower()

        if verb == "quit" or verb == "q":
            break
        elif verb == "discover":
            devices = cmd_discover(uid, secret)
            if devices:
                for i, d in enumerate(devices):
                    print(f"  [{i}] {d['name']} ({d['did'][:8]}...) at {d['ip']}")
            print()
        elif verb == "ping":
            if len(parts) < 2:
                print("Usage: ping <index>")
                continue
            idx = int(parts[1])
            if idx < 0 or idx >= len(devices):
                print(f"Invalid index. Use 0-{len(devices)-1}")
                continue
            d = devices[idx]
            cmd_ping(uid=uid, secret=secret, did=d["did"], ip=d["ip"])
            print()
        elif verb == "cmd":
            if len(parts) < 4:
                print("Usage: cmd <index> <key> <payload>")
                print("  e.g.: cmd 0 led_cmd 1")
                continue
            idx = int(parts[1])
            if idx < 0 or idx >= len(devices):
                print(f"Invalid index. Use 0-{len(devices)-1}")
                continue
            d = devices[idx]
            cmd_cmd(uid=uid, secret=secret, did=d["did"], ip=d["ip"], key_name=parts[2], payload=" ".join(parts[3:]))
            print()
        else:
            print(f"Unknown command: {verb}")


# ── CLI ───────────────────────────────────────────────────────────────────────

def main():
    parser = argparse.ArgumentParser(
        description="Nexora LAN Protocol Test Tool",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__,
    )
    sub = parser.add_subparsers(dest="command", help="Command to run")

    # discover
    p_disc = sub.add_parser("discover", help="Broadcast DISCOVER, list devices")
    p_disc.add_argument("--uid", default=os.environ.get("NEXORA_UID"), help="User ID (or NEXORA_UID env)")
    p_disc.add_argument("--secret", default=os.environ.get("NEXORA_SECRET"), help="MQTT secret (or NEXORA_SECRET env)")

    # cmd
    p_cmd = sub.add_parser("cmd", help="Send a command to a device")
    p_cmd.add_argument("--uid", default=os.environ.get("NEXORA_UID"), help="User ID")
    p_cmd.add_argument("--secret", default=os.environ.get("NEXORA_SECRET"), help="MQTT secret")
    p_cmd.add_argument("--did", required=True, help="Device ID")
    p_cmd.add_argument("--ip", required=True, help="Device IP address")
    p_cmd.add_argument("--key", dest="key_name", required=True, help="Command key (e.g. led_cmd)")
    p_cmd.add_argument("--payload", required=True, help="Command payload (e.g. 1)")

    # ping
    p_ping = sub.add_parser("ping", help="Ping a device")
    p_ping.add_argument("--uid", default=os.environ.get("NEXORA_UID"), help="User ID")
    p_ping.add_argument("--secret", default=os.environ.get("NEXORA_SECRET"), help="MQTT secret")
    p_ping.add_argument("--did", required=True, help="Device ID")
    p_ping.add_argument("--ip", required=True, help="Device IP address")

    # listen
    sub.add_parser("listen", help="Passively listen for LAN traffic")

    # interactive
    p_int = sub.add_parser("interactive", help="Discover then interactive control")
    p_int.add_argument("--uid", default=os.environ.get("NEXORA_UID"), help="User ID")
    p_int.add_argument("--secret", default=os.environ.get("NEXORA_SECRET"), help="MQTT secret")

    args = parser.parse_args()

    if not args.command:
        parser.print_help()
        sys.exit(1)

    if args.command == "listen":
        cmd_listen()
        return

    # All other commands need uid + secret
    if not getattr(args, "uid", None) or not getattr(args, "secret", None):
        print("ERROR: --uid and --secret are required (or set NEXORA_UID / NEXORA_SECRET)")
        sys.exit(1)

    kwargs = vars(args)
    cmd_fn = {
        "discover": cmd_discover,
        "cmd": cmd_cmd,
        "ping": cmd_ping,
        "interactive": cmd_interactive,
    }[args.command]

    cmd_fn(**kwargs)


if __name__ == "__main__":
    main()
