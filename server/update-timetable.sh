#!/bin/sh
# Run independently of planner traffic. Replace only a complete, recent edition.
set -eu
cd /opt/bulk/rendezvous
umask 077
work=$(mktemp -d timetable/.build.XXXXXXXX)
trap 'rm -f "$work/feed.zip" "$work/headers" "$work/edition.gz"; rmdir "$work"' EXIT
curl --disable --fail --silent --show-error --max-filesize 160000000 --max-time 240 \
  -D "$work/headers" -o "$work/feed.zip" https://odata.tfgm.com/opendata/downloads/TfGMgtfsnew.zip
python3 -B server/manchester.py "$work/feed.zip" "$work/edition.gz" "$work/headers"
chmod 644 "$work/edition.gz"
mv "$work/edition.gz" timetable/greater-manchester-v1.json.gz
