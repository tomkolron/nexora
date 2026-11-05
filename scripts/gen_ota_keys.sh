#!/usr/bin/env bash
# The Ed25519 keys OTA updates are signed with (backend/src/ota/signing.rs).
# Devices trust every public key in firmware/keys/ota_public_key.h, so a key
# can be rotated with no USB flash:
#
#   scripts/gen_ota_keys.sh               first key, if there's none yet
#   scripts/gen_ota_keys.sh --add         add a new key (rotation, step 1)
#   scripts/gen_ota_keys.sh --retire ID   drop a key (step 3: only once
#                                         GET /admin/ota-keys says no device
#                                         trusts it alone)
#
# Private keys: certs/ota_private*.pem (gitignored; a retired one moves to
# certs/retired/). Every run rewrites the header with all current keys and
# prints NEXORA_OTA_SIGNING_KEY for the backend (secrets/<env>.env): change
# both together, then rebuild and update devices as usual (step 2).
#
# It never replaces an existing key: devices already built keep trusting it.
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CERTS="${OTA_CERTS_DIR:-$REPO/certs}"
HEADER="${OTA_KEY_HEADER:-$REPO/firmware/keys/ota_public_key.h}"
mkdir -p "$CERTS" "$(dirname "$HEADER")"

pub_hex() { openssl pkey -in "$1" -pubout -outform DER 2>/dev/null | tail -c 32 | od -An -v -tx1 | tr -d ' \n'; }
key_id() { pub_hex "$1" | cut -c1-8; }
new_key() { openssl genpkey -algorithm ed25519 -out "$1" 2>/dev/null && chmod 600 "$1" && echo "Made key $(key_id "$1"): $1"; }
# Oldest first: the original key, then added ones by date. The first signs the
# single `signature` field (backend/src/ota/signing.rs).
keys() {
  [ -f "$CERTS/ota_private.pem" ] && echo "$CERTS/ota_private.pem"
  ls "$CERTS"/ota_private-*.pem 2>/dev/null | sort
  return 0
}

case "${1:-}" in
  "")
    if [ -z "$(keys)" ]; then new_key "$CERTS/ota_private.pem"; fi ;;
  --add)
    new_key "$CERTS/ota_private-$(date +%Y%m%d%H%M%S).pem" ;;
  --retire)
    id="${2:?--retire needs a key id (scripts/gen_ota_keys.sh lists them)}"
    found=""
    for k in $(keys); do [ "$(key_id "$k")" = "$id" ] && found="$k"; done
    [ -n "$found" ] || { echo "No key $id in $CERTS" >&2; exit 1; }
    [ "$(keys | wc -l)" -gt 1 ] || { echo "$id is the only key: add its successor first (--add)" >&2; exit 1; }
    mkdir -p "$CERTS/retired" && mv "$found" "$CERTS/retired/" && echo "Retired key $id (moved to $CERTS/retired/)" ;;
  *)
    sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2 ;;
esac

[ -n "$(keys)" ] || { echo "No keys in $CERTS" >&2; exit 1; }
{
  echo "#pragma once"
  echo "// Ed25519 public keys OTA updates are checked against: a device accepts an"
  echo "// update signed by any of them. Written by scripts/gen_ota_keys.sh from"
  echo "// certs/ota_private*.pem; the backend signs with their pairs."
  echo "#include <stdint.h>"
  echo "#include <stddef.h>"
  echo ""
  echo "static const uint8_t NEXORA_OTA_PUBLIC_KEYS[][32] = {"
  for k in $(keys); do
    echo "  { $(pub_hex "$k" | sed 's/../0x&, /g; s/, $//') },  // $(key_id "$k")"
  done
  echo "};"
  echo "#define NEXORA_OTA_PUBLIC_KEY_COUNT (sizeof(NEXORA_OTA_PUBLIC_KEYS) / 32)"
  echo "// The first key, for code that takes one (DeviceOptions::otaPubKey)."
  echo "#define NEXORA_OTA_PUBLIC_KEY (NEXORA_OTA_PUBLIC_KEYS[0])"
} > "$HEADER"

seeds=""
for k in $(keys); do
  s=$(openssl pkey -in "$k" -outform DER 2>/dev/null | tail -c 32 | base64)
  seeds="${seeds:+$seeds,}$s"
done
echo ""
echo "Keys: $(for k in $(keys); do printf '%s ' "$(key_id "$k")"; done)"
echo "Header: $HEADER"
echo ""
echo "Set this for the backend (scripts/secrets edit <env>), with the header deployed alongside:"
echo ""
echo "  NEXORA_OTA_SIGNING_KEY=$seeds"
