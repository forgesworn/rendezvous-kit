#!/bin/sh
# Plain systemd install of the Evenway own service (Debian or Ubuntu first).
# The Docker Compose bundle in the parent folder is the recommended route; use
# this if you prefer no Docker. Run as root from a checkout of this repository:
#   sudo sh server/own/systemd/install.sh
# It installs files and units but does not start anything: run setup, build the
# graph, then enable the units as printed at the end.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
SRC=$(cd "$HERE/../.." && pwd)          # the repository's server/ folder
DEST=/opt/evenway/server
OWN="$DEST/own"
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || die "Run as root."
command -v systemctl >/dev/null 2>&1 || die "systemd is required."
for tool in node python3 caddy; do command -v "$tool" >/dev/null 2>&1 || die "$tool is not installed."; done
major=$(node -p 'process.versions.node.split(".")[0]')
[ "$major" -ge 22 ] || die "Node 22 or later is required."
command -v valhalla_service >/dev/null 2>&1 || printf 'Note: valhalla_service is not installed. Install the version named in versions.env before building the graph.\n'

id evenway >/dev/null 2>&1 || useradd --system --home-dir /opt/evenway --shell /usr/sbin/nologin evenway
mkdir -p "$OWN/systemd" /etc/caddy/tls
for f in planner.mjs limits.mjs lanes.mjs tiles.mjs traffic.py scotland.py postcodes.py; do cp "$SRC/$f" "$DEST/$f"; done
for f in lib.mjs infod.mjs evenway.mjs check-graph.mjs versions.env Caddyfile fetch-postcodes.py; do cp "$SRC/own/$f" "$OWN/$f"; done
cp "$SRC/own/systemd/build-graph-native.sh" "$OWN/systemd/"
# The bundle reads the place lists and the QR encoder from the repository, and serves the planner from it.
mkdir -p /opt/evenway/docs
cp -R "$SRC/../docs/." /opt/evenway/docs/
# The web app, built once from the checkout and served without the key.
[ -f "$SRC/../navigation/dist/index.html" ] || node "$SRC/../navigation/scripts/build.mjs"
mkdir -p /opt/evenway/navigation
cp -R "$SRC/../navigation/dist" /opt/evenway/navigation/dist

# One Caddyfile for both routes: the same key check, reached over loopback.
sed -e 's#info:18573#127.0.0.1:18573#' -e 's#gateway:18571#127.0.0.1:18571#' -e 's#tiles:18570#127.0.0.1:18570#' \
    -e 's#/data/site#/opt/evenway/server/own/data/site#' -e 's#/data/web#/opt/evenway/server/own/data/web#' -e 's#/data/planner#/opt/evenway/server/own/data/planner#' "$SRC/own/Caddyfile" > /etc/caddy/Caddyfile
mkdir -p /etc/systemd/system/caddy.service.d
cat > /etc/systemd/system/caddy.service.d/evenway.conf <<'C'
[Service]
EnvironmentFile=/opt/evenway/server/own/.env
StandardOutput=null
C
for u in "$HERE"/evenway-*.service "$HERE"/evenway-*.timer; do cp "$u" /etc/systemd/system/; done
systemctl daemon-reload

printf '\nFiles are installed. Next, in order:\n'
printf '  1. cd %s && node evenway.mjs setup\n' "$OWN"
printf '  2. chown -R evenway:evenway %s/data\n' "$OWN"
printf '  3. sh %s/systemd/build-graph-native.sh build\n' "$OWN"
printf '  4. systemctl restart caddy && systemctl enable --now evenway-valhalla evenway-gateway evenway-info\n'
printf '  5. Optional: systemctl enable --now evenway-wales.timer evenway-scotland.timer\n'
printf 'The planner is served at /planner/. Its map tiles and Greater Manchester timetable need the Docker Compose bundle; without them the planner still routes.\n'
