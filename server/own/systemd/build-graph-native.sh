#!/bin/sh
# Build the routing graph with Valhalla programs installed on this machine.
# Install the Valhalla version named in ../versions.env first; tiles built by
# one version are not reliably readable by another.
#   sh build-graph-native.sh build
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
OWN="$HERE/.."
. "$OWN/versions.env"
DATA="${DATA_DIR:-$OWN/data}"
EXTRACT_URL="${EXTRACT_URL:-https://download.geofabrik.de/europe/united-kingdom-latest.osm.pbf}"
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }
[ "${1:-}" = build ] || die "Usage: sh build-graph-native.sh build"
for tool in valhalla_build_config valhalla_build_admins valhalla_build_tiles valhalla_build_extract valhalla_service curl node; do
  command -v "$tool" >/dev/null 2>&1 || die "$tool is not installed."
done
WORK="$DATA/graph-build"
[ ! -e "$WORK" ] || die "$WORK exists from an earlier attempt. Move it aside first."
mkdir -p "$WORK/tiles"
curl -fL --proto '=https' --tlsv1.2 -o "$WORK/extract.osm.pbf" "$EXTRACT_URL"
curl -fsSL --proto '=https' --tlsv1.2 -o "$WORK/extract.md5" "$EXTRACT_URL.md5"
want=$(awk '{print $1}' "$WORK/extract.md5")
if command -v md5sum >/dev/null 2>&1; then got=$(md5sum "$WORK/extract.osm.pbf" | awk '{print $1}'); else got=$(md5 -q "$WORK/extract.osm.pbf"); fi
[ "$got" = "$want" ] || die "The download did not match its published checksum."
valhalla_build_config \
  --mjolnir-tile-dir "$WORK/tiles" \
  --mjolnir-tile-extract "$WORK/valhalla_tiles.tar" \
  --mjolnir-admin "$WORK/admin.sqlite" \
  --httpd-service-listen tcp://127.0.0.1:18572 \
  > "$WORK/valhalla.json"
valhalla_build_admins -c "$WORK/valhalla.json" "$WORK/extract.osm.pbf"
valhalla_build_tiles -c "$WORK/valhalla.json" "$WORK/extract.osm.pbf"
valhalla_build_extract -c "$WORK/valhalla.json" -v
# Check with a temporary router on a spare loopback port, then switch.
sed 's/18572/18579/' "$WORK/valhalla.json" > "$WORK/check.json"
valhalla_service "$WORK/check.json" 1 >/dev/null 2>&1 &
router=$!
trap 'kill "$router" 2>/dev/null || true' EXIT
for _ in $(seq 1 60); do curl -fs http://127.0.0.1:18579/status >/dev/null 2>&1 && break; sleep 2; done
node "$OWN/check-graph.mjs" http://127.0.0.1:18579 || die "The graph failed its checks. Nothing was switched."
kill "$router"; trap - EXIT
mkdir -p "$DATA/stamps"
if [ -n "$(ls -A "$DATA/graph" 2>/dev/null)" ]; then mv "$DATA/graph" "$DATA/graph-previous-$(date -u +%Y%m%d%H%M%S)"; else rmdir "$DATA/graph" 2>/dev/null || true; fi
rm -f "$WORK/check.json"
sed "s#$WORK#$DATA/graph#g" "$WORK/valhalla.json" > "$WORK/valhalla.json.final" && mv "$WORK/valhalla.json.final" "$WORK/valhalla.json"
mv "$WORK/extract.osm.pbf" "$DATA/extract.osm.pbf.used"
rm -rf "$WORK/tiles"
mv "$WORK" "$DATA/graph"
printf '{"date":"%s"}\n' "$(date -u +%Y-%m-%d)" > "$DATA/stamps/graph.json"
echo "Graph switched. Restart the router: systemctl restart evenway-valhalla"
