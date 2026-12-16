#!/bin/sh
# Build, import and check the routing graph for your own Evenway service.
#
#   sh build-graph.sh build         download the UK extract from Geofabrik, build, check, switch
#   sh build-graph.sh import DIR    check and switch a graph built on another machine
#
# Run "build" on a desktop with about 16 GiB of memory and 40 GiB of free disk
# if your service is small, then copy data/graph to the service and run "import".
# The build is tied to the Valhalla version in versions.env: build with the same
# version the service runs, and rebuild whenever you change it.
#
# Network use: the build downloads one file from download.geofabrik.de. The
# build itself and the checks run with no network. Nothing is sent anywhere.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
. "$HERE/versions.env"
DATA="${DATA_DIR:-$HERE/data}"
EXTRACT_URL="${EXTRACT_URL:-https://download.geofabrik.de/europe/united-kingdom-latest.osm.pbf}"
IMAGE="ghcr.io/valhalla/valhalla-scripted:$VALHALLA_TAG"
NODE_IMAGE="node:$NODE_TAG"
TIMEZONES="${BUILD_TIME_ZONES:-False}"
THREADS="${BUILD_THREADS:-2}"
STAMP=$(date -u +%Y-%m-%d)
CHECK_NAME="evenway-check-$$"
CHECK_NET="evenway-check-net-$$"

say() { printf '%s\n' "$*"; }
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

command -v docker >/dev/null 2>&1 || die "Docker is required."

cleanup() {
  docker stop "$CHECK_NAME" >/dev/null 2>&1 || true
  docker network rm "$CHECK_NET" >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM

memory_gib() {
  if [ -r /proc/meminfo ]; then
    awk '/MemTotal/ { printf "%d", $2 / 1048576 }' /proc/meminfo
  else
    echo $(( $(sysctl -n hw.memsize 2>/dev/null || echo 0) / 1073741824 ))
  fi
}

free_gib() { df -Pk "$1" | awk 'NR == 2 { printf "%d", $4 / 1048576 }'; }

md5_of() {
  if command -v md5sum >/dev/null 2>&1; then md5sum "$1" | awk '{print $1}'; else md5 -q "$1"; fi
}

# Run the checks against a graph directory with a throwaway, offline router.
check_graph() {
  dir=$1
  [ -f "$dir/valhalla_tiles.tar" ] || die "$dir has no valhalla_tiles.tar"
  [ -f "$dir/valhalla.json" ] || die "$dir has no valhalla.json"
  say "Checking the graph (starts a temporary offline router)..."
  docker network create --internal "$CHECK_NET" >/dev/null
  docker run -d --rm --name "$CHECK_NAME" --network "$CHECK_NET" --network-alias valhalla \
    -v "$dir:/custom_files" \
    -e use_tiles_ignore_pbf=True -e force_rebuild=False -e serve_tiles=True -e build_tar=True -e server_threads=2 \
    "$IMAGE" >/dev/null
  docker run --rm --network "$CHECK_NET" -v "$HERE/..:/app:ro" "$NODE_IMAGE" \
    node /app/own/check-graph.mjs http://valhalla:8002 || die "The graph failed its checks. Nothing was switched."
  cleanup
}

# Move the checked graph into place, keeping the previous one beside it.
switch_graph() {
  new=$1
  mkdir -p "$DATA/stamps"
  if [ -e "$DATA/graph" ] && [ -n "$(ls -A "$DATA/graph" 2>/dev/null)" ]; then
    mv "$DATA/graph" "$DATA/graph-previous-$(date -u +%Y%m%d%H%M%S)"
  elif [ -d "$DATA/graph" ]; then
    rmdir "$DATA/graph"
  fi
  mv "$new" "$DATA/graph"
  printf '{"date":"%s"}\n' "$STAMP" > "$DATA/stamps/graph.json"
  say "Graph switched. The previous graph (if any) is kept beside it as data/graph-previous-*."
  if [ -f "$HERE/compose.yaml" ] && (cd "$HERE" && docker compose ps --status running -q valhalla 2>/dev/null | grep -q .); then
    (cd "$HERE" && docker compose restart valhalla)
  fi
}

case "${1:-}" in
  build)
    mkdir -p "$DATA"
    mem=$(memory_gib); free=$(free_gib "$DATA")
    say "This machine: about ${mem} GiB memory, ${free} GiB free disk."
    [ "$mem" -ge 14 ] || say "Warning: building the UK graph is unproven below about 16 GiB of memory. If it fails, build on a larger machine and use import."
    [ "$free" -ge 40 ] || die "At least 40 GiB of free disk is needed for the build."
    WORK="$DATA/graph-build"
    [ ! -e "$WORK" ] || die "$WORK exists from an earlier attempt. Move it aside first."
    mkdir -p "$WORK"
    say "Downloading the extract from Geofabrik (about 2 GB)..."
    curl -fL --proto '=https' --tlsv1.2 -o "$WORK/extract.osm.pbf" "$EXTRACT_URL"
    curl -fsSL --proto '=https' --tlsv1.2 -o "$WORK/extract.md5" "$EXTRACT_URL.md5"
    want=$(awk '{print $1}' "$WORK/extract.md5")
    [ "$(md5_of "$WORK/extract.osm.pbf")" = "$want" ] || die "The download did not match its published checksum."
    say "Building tiles with Valhalla $VALHALLA_TAG (tens of minutes)..."
    docker run --rm --network none -v "$WORK:/custom_files" \
      -e use_tiles_ignore_pbf=False -e force_rebuild=True -e serve_tiles=False -e build_tar=True \
      -e build_admins=True -e build_time_zones="$TIMEZONES" -e server_threads="$THREADS" "$IMAGE"
    mv "$WORK/extract.osm.pbf" "$DATA/extract.osm.pbf.used"
    check_graph "$WORK"
    switch_graph "$WORK"
    say "The extract is kept at data/extract.osm.pbf.used for your next rebuild. Move it aside to free the disk."
    ;;
  import)
    [ -n "${2:-}" ] || die "Usage: sh build-graph.sh import DIR"
    src=$(cd "$2" && pwd)
    mkdir -p "$DATA"
    WORK="$DATA/graph-build"
    [ ! -e "$WORK" ] || die "$WORK exists from an earlier attempt. Move it aside first."
    mkdir -p "$WORK"
    for f in valhalla_tiles.tar valhalla.json admin.sqlite timezones.sqlite; do
      [ ! -f "$src/$f" ] || cp "$src/$f" "$WORK/$f"
    done
    check_graph "$WORK"
    switch_graph "$WORK"
    ;;
  *)
    die "Usage: sh build-graph.sh build | import DIR"
    ;;
esac
