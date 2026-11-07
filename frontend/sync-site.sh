#!/bin/sh
# Copies the exported site ($1) into the directory nginx serves ($2), the
# `web` service's whole job (frontend/Dockerfile, docker-compose.yml).
#
# rsync writes each file under a temporary name and renames it into place, so
# nginx never serves a half-written file. Hashed assets (_next/) go first and
# old ones are kept for 30 days: a page loaded before the deploy can still
# fetch the chunks it refers to. Everything else is replaced exactly (compared
# by content, not size and time), so a removed page stops being served.
set -eu
src=${1%/}
dest=${2%/}

mkdir -p "$dest/_next"
rsync -a "$src/_next/" "$dest/_next/"
rsync -a --checksum --delete --exclude=/_next/ "$src/" "$dest/"

# Old builds' assets, once they're 30 days old (mtime is the build's).
(cd "$dest/_next" && find . -type f -mtime +30) | while read -r f; do
  [ -e "$src/_next/$f" ] || rm -f "$dest/_next/$f"
done
find "$dest/_next" -mindepth 1 -type d -empty -delete
echo "site synced to $dest ($(find "$dest" -type f | wc -l) files)"
