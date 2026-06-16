#!/usr/bin/env bash
# Generates a fresh Ed25519 keypair for OTA manifest signing.
#   Private key → certs/ota_private.pem       (gitignored — keep secret)
#   Public key  → firmware/keys/ota_public_key.h (committed — embedded in firmware)
#
# Run this once before prod, and any time you need to rotate keys.
# After running, redeploy the backend with NEXORA_OTA_SIGNING_KEY set to the
# base64 seed printed below, and reflash all devices with the new firmware.

set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

mkdir -p "$REPO/certs"
PRIV="$REPO/certs/ota_private.pem"
HEADER="$REPO/firmware/keys/ota_public_key.h"

openssl genpkey -algorithm ed25519 -out "$PRIV"
chmod 600 "$PRIV"

# Raw 32-byte public key (strip 12-byte SPKI header from DER)
PUB_HEX=$(openssl pkey -in "$PRIV" -pubout -outform DER 2>/dev/null | tail -c 32 | xxd -p | tr -d '\n')

# Format as C array
C_BYTES=$(echo "$PUB_HEX" | sed 's/../0x\U&, /g' | sed 's/0x\(.\{2\}\)/0x\1/g')
C_BYTES=$(python3 -c "
h = '$PUB_HEX'
pairs = [h[i:i+2] for i in range(0, len(h), 2)]
rows = [pairs[i:i+8] for i in range(0, 32, 8)]
print(',\n  '.join(', '.join('0x'+b for b in row) for row in rows))
")

cat > "$HEADER" <<EOF
#pragma once
// Ed25519 public key for OTA manifest verification.
// The matching private key is in certs/ota_private.pem (gitignored).
// Backend signs manifests with it; firmware verifies before applying OTA.

#include <stdint.h>

static const uint8_t NEXORA_OTA_PUBLIC_KEY[32] = {
  ${C_BYTES},
};
EOF

# Raw 32-byte private key seed as base64 — set this as NEXORA_OTA_SIGNING_KEY
PRIV_B64=$(openssl pkey -in "$PRIV" -outform DER 2>/dev/null | tail -c 32 | base64)

echo ""
echo "✓ Private key: $PRIV"
echo "✓ Public key:  $HEADER"
echo ""
echo "Set this in your backend env (keep secret, never commit):"
echo ""
echo "  NEXORA_OTA_SIGNING_KEY=$PRIV_B64"
echo ""
echo "Redeploy the backend and reflash all devices after rotating keys."
