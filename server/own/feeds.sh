#!/bin/sh
# Refresh the optional feeds. The working directory is data/site.
# A failed run leaves the previous file in place; the apps treat an old
# snapshot as expired. Each run reaches only its feed's official publisher.
n=0
while :; do
  if [ "${FEED_WALES:-0}" = 1 ] && [ $((n % 5)) -eq 0 ]; then
    python3 -B /app/traffic.py >/dev/null 2>&1 || true
  fi
  # Twice a day, about 12 hours apart, with a first run at start.
  if [ "${FEED_SCOTLAND:-0}" = 1 ] && [ $((n % 720)) -eq 0 ]; then
    python3 -B /app/scotland.py >/dev/null 2>&1 || true
  fi
  # Once a day, with a first run at start. The pack is good for 72 hours.
  if [ "${FEED_TIMETABLE:-0}" = 1 ] && [ $((n % 1440)) -eq 0 ]; then
    python3 -B /app/own/fetch-timetable.py /data >/dev/null 2>&1 || true
  fi
  n=$(( (n + 1) % 4320 ))
  sleep 60
done
