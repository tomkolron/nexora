#!/bin/sh
# Installs or updates the Nexora desktop app (Linux x86_64) for the current
# user, with a launcher entry and icon, so it shows up in the app menu.
#
#   curl -fsSL https://mqtt.trackbudget.app/install.sh | sh
#
# Run it again to update to the latest release. To remove everything it added:
#
#   curl -fsSL https://mqtt.trackbudget.app/install.sh | sh -s -- --uninstall
#
# Nothing is installed system-wide and no root is needed. Files:
#   ~/.local/share/nexora/Nexora.AppImage       the app
#   ~/.local/bin/nexora                         symlink, to start it from a terminal
#   ~/.local/share/applications/nexora.desktop  the launcher entry
#   ~/.local/share/icons/hicolor/512x512/apps/nexora.png

set -eu

SITE="${NEXORA_SITE:-https://mqtt.trackbudget.app}"
DATA="${XDG_DATA_HOME:-$HOME/.local/share}"
APP_DIR="$DATA/nexora"
APPIMAGE="$APP_DIR/Nexora.AppImage"
BIN_LINK="$HOME/.local/bin/nexora"
DESKTOP_FILE="$DATA/applications/nexora.desktop"
ICON_FILE="$DATA/icons/hicolor/512x512/apps/nexora.png"

say() { printf '%s\n' "$*"; }
fail() { printf 'nexora install: %s\n' "$*" >&2; exit 1; }

refresh_menus() {
  command -v update-desktop-database >/dev/null 2>&1 &&
    update-desktop-database "$DATA/applications" >/dev/null 2>&1 || true
  command -v gtk-update-icon-cache >/dev/null 2>&1 &&
    gtk-update-icon-cache -q -t "$DATA/icons/hicolor" >/dev/null 2>&1 || true
}

if [ "${1:-}" = "--uninstall" ]; then
  rm -f "$APPIMAGE" "$DESKTOP_FILE" "$ICON_FILE"
  [ -L "$BIN_LINK" ] && rm -f "$BIN_LINK"
  rmdir "$APP_DIR" 2>/dev/null || true
  refresh_menus
  say "Nexora removed."
  exit 0
fi

[ "$(uname -s)" = "Linux" ] || fail "this installer is for Linux."
[ "$(uname -m)" = "x86_64" ] || fail "only x86_64 builds exist so far (this machine is $(uname -m))."
command -v curl >/dev/null 2>&1 || fail "curl is required."

# The site's /releases/latest returns {"manifestUrl":…,"manifest":{"version":…,"downloads":{…}}}.
manifest="$(curl -fsSL "$SITE/releases/latest")" || fail "could not reach $SITE."
field() {
  printf '%s' "$manifest" | tr -d '\n' |
    sed -n "s/.*\"$1\" *: *\"\([^\"]*\)\".*/\1/p"
}
version="$(field version)"
url="$(field linux-x86_64-appimage)"
[ -n "$url" ] || fail "the latest release (${version:-unknown}) has no Linux build."
case "$url" in
  http://* | https://*) ;;
  *) url="https://$url" ;;
esac

say "Installing Nexora${version:+ v$version}…"
mkdir -p "$APP_DIR" "$(dirname "$BIN_LINK")" "$(dirname "$DESKTOP_FILE")" "$(dirname "$ICON_FILE")"

# Download next to the target and rename, so a running copy keeps working
# and an interrupted download never leaves a broken app behind.
tmp="$APPIMAGE.download"
trap 'rm -f "$tmp"' EXIT
curl -fL --progress-bar -o "$tmp" "$url" || fail "download failed: $url"
chmod +x "$tmp"
mv -f "$tmp" "$APPIMAGE"

curl -fsSL -o "$ICON_FILE" "$SITE/logo/nexora-icon-512.png" ||
  say "(could not download the icon; the launcher entry will have a generic one)"

ln -sf "$APPIMAGE" "$BIN_LINK"

# StartupWMClass matches the window class, so the launcher and docks group
# the running window with this entry.
cat >"$DESKTOP_FILE" <<EOF
[Desktop Entry]
Type=Application
Name=Nexora
GenericName=Smart Home
Comment=Control your Nexora devices, rooms and scenes
Exec=$APPIMAGE
Icon=$ICON_FILE
Terminal=false
Categories=Utility;
Keywords=smart home;iot;devices;
StartupWMClass=nexora-app
EOF

refresh_menus

say "Nexora ${version:+v$version }installed. Open it from your app launcher (search \"Nexora\") or run: nexora"
case ":$PATH:" in
  *":$HOME/.local/bin:"* | *":$HOME/.local/bin/:"*) ;;
  *) say "(~/.local/bin is not on your PATH, so the 'nexora' command needs the full path: $BIN_LINK)" ;;
esac
