"""Pack the fixed Greater Manchester GTFS export for local journey planning."""
import bisect
import csv
import datetime as dt
from email.utils import parsedate_to_datetime
import gzip
import hashlib
import io
import itertools
import json
from pathlib import Path
import sys
import zipfile
from zoneinfo import ZoneInfo

LONDON = ZoneInfo("Europe/London")
CREDIT = ("Contains Transport for Greater Manchester data. Contains OS data © Crown copyright "
          "and database right 2025. Contains public sector information licensed under the "
          "Open Government Licence v3.0. © OpenStreetMap contributors")
FEED = "https://odata.tfgm.com/opendata/downloads/TfGMgtfsnew.zip"


def records(z, name, fields):
    with z.open(name + ".txt") as f:
        rows = csv.reader(io.TextIOWrapper(f, encoding="utf-8-sig", newline=""))
        columns = next(rows)
        indices = [columns.index(field) for field in fields.split()]
        for row in rows:
            if row:
                yield tuple(row[j] for j in indices)


def services(z, dates):
    names = [day.strftime("%Y%m%d") for day in dates]
    masks = {}
    cols = "service_id monday tuesday wednesday thursday friday saturday sunday start_date end_date"
    for code, *week, start, end in records(z, "calendar", cols):
        masks[code] = sum(1 << i for i, name in enumerate(names)
                          if start <= name <= end and week[dates[i].weekday()] == "1")
    for code, date, kind in records(z, "calendar_dates", "service_id date exception_type"):
        if date not in names:
            continue
        bit = 1 << names.index(date)
        mask = masks.get(code, 0)
        if kind not in ("1", "2"):
            raise ValueError("Invalid service exception")
        masks[code] = mask | bit if kind == "1" else mask & ~bit
    return masks


def seconds(value):
    h, m, s = map(int, value.split(":"))
    if not (0 <= h < 48 and 0 <= m < 60 and 0 <= s < 60):
        raise ValueError("Unsupported service time")
    return 3600 * h + 60 * m + s


def point(lat, lon):
    if not (52 < float(lat) < 55 and -4 < float(lon) < 0):
        raise ValueError("Unexpected region")
    return round(float(lat) * 100000), round(float(lon) * 100000)


def path_shape(vertices, path, stops):
    """Simplify between stops, always retaining the closest point by distance along the shape."""
    distances = [d for d, _, _ in vertices]
    if any(a > b for a, b in zip(distances, distances[1:])):
        raise ValueError("Reversed shape")
    chosen = []
    for stop, flags, metres in path:
        i = min(len(vertices) - 1, bisect.bisect_left(distances, metres))
        if i and abs(distances[i - 1] - metres) < abs(distances[i] - metres):
            i -= 1
        _, y, x = vertices[i]
        sy, sx, _ = stops[stop]
        # Do not attach a mismatched shape to a valid timetable.
        if abs(sy-y) > 140 or abs(sx-x) > 210 or (chosen and i < chosen[-1]):
            return []
        chosen.append(i)
    keep = set(chosen)
    pending = list(zip(chosen, chosen[1:]))
    while pending:
        a, b = pending.pop()
        _, y, x = vertices[a]
        dx = (vertices[b][2] - x) * 0.66
        dy = (vertices[b][1] - y) * 1.11
        size = dx*dx + dy*dy
        worst = 36
        split = None
        for i in range(a+1, b):
            east = (vertices[i][2] - x) * 0.66
            north = (vertices[i][1] - y) * 1.11
            t = max(0, min(1, (east*dx + north*dy) / size)) if size else 0
            gap = (east - dx*t)**2 + (north - dy*t)**2
            if gap > worst:
                worst, split = gap, i
        if split is not None:
            keep.add(split)
            pending.extend([(a, split), (split, b)])
    order = {index: rank for rank, index in enumerate(sorted(keep))}
    flat = []
    y = x = 0
    for index in order:
        _, lat, lon = vertices[index]
        flat.extend([lat-y, lon-x])
        y, x = lat, lon
    for row, i in zip(path, chosen):
        row[2] = order[i]
    return flat


def compile_feed(z, first):
    if sum(row.file_size for row in z.infolist()) > 1200000000:
        raise ValueError("Unexpected feed size")
    if set(records(z, "agency", "agency_timezone")) != {("Europe/London",)}:
        raise ValueError("Unexpected time zone")
    dates = [first + dt.timedelta(days=i) for i in range(24)]
    # GTFS day zero is local noon minus twelve elapsed hours, including clock changes.
    days = [int(dt.datetime.combine(d, dt.time(12), LONDON).timestamp()) - 43200 for d in dates]
    masks = services(z, dates)
    stops = []
    codes = {}
    for key, name, lat, lon in records(z, "stops", "stop_id stop_name stop_lat stop_lon"):
        if key in codes:
            raise ValueError("Duplicate stop")
        codes[key] = len(stops)
        stops.append([*point(lat, lon), name[:120]])
    lines = {key: ({"0": "TRAM", "3": "BUS"}[kind], name[:80])
             for key, kind, name in records(z, "routes", "route_id route_type route_short_name")
             if kind in ("0", "3")}
    trips = {key: (line, masks.get(sid), shape, head[:120])
             for key, line, sid, shape, head in records(z, "trips", "trip_id route_id service_id shape_id trip_headsign")
             if line in lines and masks.get(sid)}
    runs, paths, lookup, shapes = {}, [], {}, {}
    pending_trips = set(trips)
    cols = "trip_id arrival_time departure_time stop_id stop_sequence pickup_type drop_off_type shape_dist_traveled"
    for key, group in itertools.groupby(records(z, "stop_times", cols), lambda r: r[0]):
        if key not in trips:
            continue
        pending_trips.remove(key)
        line, mask, shape, head = trips[key]
        path, times = [], []
        for _, arr, dep, code, _, pick, drop, metres in sorted(group, key=lambda r: int(r[4])):
            # Reservations and driver-arranged stops cannot be assumed available.
            flags = int(pick in ("", "0")) + 2 * int(drop in ("", "0"))
            path.append((codes[code], flags, float(metres or 0)))
            times.extend([seconds(arr), seconds(dep)])
        if not 2 <= len(path) <= 512 or any(a > b for a, b in zip(times, times[1:])):
            raise ValueError("Unusable trip")
        path_key = (shape, tuple(path))
        if path_key not in lookup:
            index = len(paths)
            lookup[path_key] = index
            shapes.setdefault(shape, []).append(index)
            paths.append([[], [list(row) for row in path]])
        start = times[0]
        pattern = (lookup[path_key], *lines[line], head, tuple(v-start for v in times))
        runs.setdefault(pattern, []).append((start, mask))
    if pending_trips:
        raise ValueError("Missing trips")
    cols = "shape_id shape_pt_lat shape_pt_lon shape_pt_sequence shape_dist_traveled"
    for shape, group in itertools.groupby(records(z, "shapes", cols), lambda r: r[0]):
        if shape not in shapes:
            continue
        vertices = [(float(d), *point(lat, lon)) for _, lat, lon, _, d in sorted(group, key=lambda r: int(r[3]))]
        for i in shapes.pop(shape):
            paths[i][0] = path_shape(vertices, paths[i][1], stops)
    for shape, path in paths:
        # Preserve unmapped stops without drawing a connecting road.
        path[:] = [v for code, flags, offset in path for v in (code, flags, offset if shape else -1)]
    return {
        "version": 1, "source": FEED, "licence": "https://opendatacommons.org/licenses/odbl/1-0/",
        "attribution": CREDIT, "days": days, "stops": stops, "paths": paths,
        "runs": [[i, mode, name, head, list(offsets), [v for item in sorted(starts) for v in item]]
                 for (i, mode, name, head, offsets), starts in runs.items()],
    }


def publication(headers, now):
    stamps = [line.split(":", 1)[1].strip() for line in headers.splitlines()
              if line.lower().startswith("last-modified:")]
    if len(stamps) != 1:
        raise ValueError("Missing publication time")
    stamp = int(parsedate_to_datetime(stamps[0]).timestamp())
    if not -300 <= now-stamp <= 3*86400:
        raise ValueError("Stale publication")
    return stamp


def build(source, target, headers):
    published = publication(headers.read_text(), int(dt.datetime.now(dt.timezone.utc).timestamp()))
    with zipfile.ZipFile(source) as z:
        data = compile_feed(z, dt.datetime.now(LONDON).date() - dt.timedelta(days=2))
    data["published"] = published
    data["sha256"] = hashlib.sha256(source.read_bytes()).hexdigest()
    data["built"] = int(dt.datetime.now(dt.timezone.utc).timestamp())
    if len(data["stops"]) < 10000 or len(data["runs"]) < 3000:
        raise ValueError("Incomplete timetable")
    for i in range(2, 5):
        modes = {run[1] for run in data["runs"] if any(mask & (1 << i) for mask in run[5][1::2])}
        # A public holiday may suspend a mode or all services for a day.
        if modes:
            break
    else:
        raise ValueError("No upcoming services")
    raw = json.dumps(data, separators=(",", ":"), ensure_ascii=False).encode()
    packed = gzip.compress(raw, compresslevel=6, mtime=0)
    if len(raw) > 48000000 or len(packed) > 12000000:
        raise ValueError(f"Timetable too large {len(raw)} {len(packed)}")
    target.write_bytes(packed)
    print("Greater Manchester", data["sha256"], len(data["stops"]), "stops", len(data["runs"]),
          "runs", sum(bool(p[0]) for p in data["paths"]), "of", len(data["paths"]), "mapped", len(raw), len(packed))


if __name__ == "__main__":
    build(Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3]))
