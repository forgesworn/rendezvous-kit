"""Refresh a fixed, country-wide Scottish road works snapshot once a day.

Reads the Scottish Road Works Register open data export (OGL v3). No
traveller input or queries reach the publisher. Only structured fields are
kept: free-text descriptions and promoters are dropped. Each works' own
geometry is converted from British National Grid to WGS84 when it is usable.
"""
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
import csv
import io
import json
import math
import os
from pathlib import Path
import re
import tempfile
import time
from urllib.parse import urlsplit
from urllib.request import build_opener, HTTPRedirectHandler
import zipfile

DAILY = 'https://downloads.srwr.scot/disruptions-export/api/v1/daily/'
BLOB_HOST = 'srwrexport.blob.core.windows.net'
BLOB_PATH = re.compile(r'/prod-disruptions-export/SRWRDisruptionsExport\d{8}\.zip')
LIFETIME = 30 * 3600          # a missed daily export makes the snapshot stale
HORIZON = LIFETIME            # works starting within the snapshot's life
MAX_ZIP = 32 << 20
MAX_CURRENT = 96 << 20
MAX_SMALL = 4 << 20
MAX_REPORTS = 15000
MAX_BYTES = 4 << 20
FILES = {'CurrentActivities.csv': MAX_CURRENT, 'CompletedActivities.csv': MAX_SMALL,
         'PotentialBusConflicts.csv': MAX_SMALL}
NEEDED = {'ActivityReference', 'PhaseNumber', 'TrafficManagement', 'ActivityStatus', 'StartDateTimeUTC',
          'EndDateTimeUTC', 'LastUpdatedDateTimeUTC', 'Street', 'Town', 'Location', 'Latitude', 'Longitude'}
# Traffic management that affects the carriageway, as (kind, wording).
EFFECTS = {
    'Road Closure': ('closure', 'road closed'),
    'Slip Closure': ('closure', 'slip road closed'),
    'Lane Closure': ('works', 'lane closure'),
    'Hard Shoulder Closure': ('works', 'hard shoulder closed'),
    'Contraflow': ('works', 'contraflow'),
    'Convoy Working': ('works', 'convoy working'),
    'Portable Traffic Lights (TTLS)': ('works', 'temporary traffic lights'),
    'Stop/Go Boards Traffic Control': ('works', 'stop/go boards'),
    'Priority System Traffic Control': ('works', 'priority traffic control'),
    'Give and Take Traffic Control': ('works', 'give and take traffic control'),
    'Road Narrowing (Two Way Working)': ('works', 'road narrowed'),
}
ACTIVE = {'In Progress', 'Commenced'}
PLANNED = {'Proposed', 'Advance Planning', 'Potential', 'Recorded'}  # any other status is left out
csv.field_size_limit(MAX_CURRENT)  # full geometry columns are long
CONTACT = re.compile(r'[@<>]|https?://|www\.|(?<![\d+])(?:0|\+44)(?:[ ()-]*\d){9,11}(?!\d)', re.I)
WHEN = re.compile(r'(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.\d{1,7})?Z')
REFERENCE = re.compile(r'[A-Za-z0-9][A-Za-z0-9/. \\-]{2,39}')
DAY = 86400


def export_file(url):
    """The publisher's export file, with whatever signed query it carries."""
    parts = urlsplit(url)
    return (parts.scheme == 'https' and parts.hostname == BLOB_HOST and parts.port is None
            and not parts.username and BLOB_PATH.fullmatch(parts.path) is not None and not parts.fragment)


class OneBlob(HTTPRedirectHandler):
    """Follow only the publisher's redirect to its own export file."""
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if req.full_url != DAILY or not export_file(newurl):
            return None
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def fetch():
    with build_opener(OneBlob).open(DAILY, timeout=60) as response:
        if response.status != 200 or not export_file(response.url):
            raise ValueError('Unexpected export location')
        date = parsedate_to_datetime(response.headers['Last-Modified'])
        if not date.tzinfo:
            raise ValueError('Missing publication time')
        return response.read(MAX_ZIP + 1), int(date.timestamp())


# British National Grid (OSGB36) to WGS84: inverse Transverse Mercator on
# the Airy 1830 ellipsoid, then a Helmert transform. Good to a few metres,
# well inside the distance works are matched within.
AIRY = (6377563.396, 6356256.909)
WGS84 = (6378137.0, 6356752.3141)
F0, LAT0, LON0, E0, N0 = 0.9996012717, math.radians(49), math.radians(-2), 400000.0, -100000.0
# OSGB36 to WGS84: metres, parts per million and arc seconds.
HELMERT = (446.448, -125.157, 542.060, -20.4894, 0.1502, 0.2470, 0.8421)


def grid_to_osgb36(e, n):
    """Latitude and longitude in radians on OSGB36 for a grid easting and northing."""
    a, b = AIRY
    e2, k = 1 - b * b / (a * a), (a - b) / (a + b)
    lat, m = LAT0, 0.0
    for _ in range(20):
        lat = (n - N0 - m) / (a * F0) + lat
        d, s = lat - LAT0, lat + LAT0
        m = b * F0 * ((1 + k + 1.25 * k**2 + 1.25 * k**3) * d
                      - (3 * k + 3 * k**2 + 21 / 8 * k**3) * math.sin(d) * math.cos(s)
                      + (15 / 8 * k**2 + 15 / 8 * k**3) * math.sin(2 * d) * math.cos(2 * s)
                      - 35 / 24 * k**3 * math.sin(3 * d) * math.cos(3 * s))
        if abs(n - N0 - m) < 1e-5:
            break
    else:
        raise ValueError('Grid conversion did not converge')
    sin, cos, tan = math.sin(lat), math.cos(lat), math.tan(lat)
    nu = a * F0 / math.sqrt(1 - e2 * sin * sin)
    rho = a * F0 * (1 - e2) / (1 - e2 * sin * sin) ** 1.5
    eta2 = nu / rho - 1
    t2, t4, t6 = tan**2, tan**4, tan**6
    de = e - E0
    vii = tan / (2 * rho * nu)
    viii = tan / (24 * rho * nu**3) * (5 + 3 * t2 + eta2 - 9 * t2 * eta2)
    ix = tan / (720 * rho * nu**5) * (61 + 90 * t2 + 45 * t4)
    x = 1 / (cos * nu)
    xi = 1 / (cos * 6 * nu**3) * (nu / rho + 2 * t2)
    xii = 1 / (cos * 120 * nu**5) * (5 + 28 * t2 + 24 * t4)
    xiia = 1 / (cos * 5040 * nu**7) * (61 + 662 * t2 + 1320 * t4 + 720 * t6)
    return (lat - vii * de**2 + viii * de**4 - ix * de**6,
            LON0 + x * de - xi * de**3 + xii * de**5 - xiia * de**7)


def osgb36_to_wgs84(lat, lon):
    """Degrees on WGS84 for a point on OSGB36 at sea level."""
    a, b = AIRY
    e2 = 1 - b * b / (a * a)
    nu = a / math.sqrt(1 - e2 * math.sin(lat) ** 2)
    x, y, z = nu * math.cos(lat) * math.cos(lon), nu * math.cos(lat) * math.sin(lon), (1 - e2) * nu * math.sin(lat)
    tx, ty, tz, ppm, *arc = HELMERT
    rx, ry, rz = (math.radians(r / 3600) for r in arc)
    scale = 1 + ppm / 1e6
    x, y, z = tx + scale * x - rz * y + ry * z, ty + rz * x + scale * y - rx * z, tz - ry * x + rx * y + scale * z
    a, b = WGS84
    e2 = 1 - b * b / (a * a)
    p = math.hypot(x, y)
    lat = math.atan2(z, p * (1 - e2))
    for _ in range(10):
        nu = a / math.sqrt(1 - e2 * math.sin(lat) ** 2)
        lat = math.atan2(z + e2 * nu * math.sin(lat), p)
    return math.degrees(lat), math.degrees(math.atan2(y, x))


def grid_to_wgs84(e, n):
    return osgb36_to_wgs84(*grid_to_osgb36(e, n))


GEOMETRY = re.compile(r'\s*(POINT|MULTIPOINT|LINESTRING|MULTILINESTRING|POLYGON|MULTIPOLYGON)\s*\(')
GROUP = re.compile(r'\(([^()]*)\)')
PAIR = re.compile(r'\s*(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s*')
MAX_WKT = 1 << 20       # characters of one geometry
MAX_PARTS = 16
MAX_POINTS = 128        # across all parts of one report
REACH = 10000           # metres from the centre point; beyond this the geometry is not trusted
TOLERANCES = (1, 2, 4, 8)  # metres of simplification allowed before falling back to the centre point
MAX_LENGTH = 50000      # metres in all; clients sample geometry this long every 10 m
CENTRE_AGREES = 50      # metres between the register's centroid and its latitude and longitude
GRID = (0, 700000, 0, 1250000)  # the National Grid's extent in metres


def parts_of(wkt):
    """Grid coordinate parts of a WKT geometry: one part per point, line or ring. Empty when unreadable."""
    kind = GEOMETRY.match(wkt)
    if not kind or len(wkt) > MAX_WKT:
        return []
    parts = []
    for group in GROUP.findall(wkt):
        pairs = group.split(',')
        points = [PAIR.fullmatch(p) for p in pairs]
        if not all(points):
            return []
        part = [(float(m[1]), float(m[2])) for m in points]
        parts.extend([[p] for p in part] if kind[1] in ('POINT', 'MULTIPOINT') else [part])
    return parts


def simplify(points, tolerance):
    """Douglas-Peucker in grid metres, keeping both ends."""
    if len(points) < 3:
        return points
    keep, stack = {0, len(points) - 1}, [(0, len(points) - 1)]
    while stack:
        i, j = stack.pop()
        (ax, ay), (bx, by) = points[i], points[j]
        length = math.hypot(bx - ax, by - ay)
        far, at = 0.0, None
        for k in range(i + 1, j):
            px, py = points[k]
            d = (abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / length) if length else math.hypot(px - ax, py - ay)
            if d > far:
                far, at = d, k
        if at is not None and far > tolerance:
            keep.add(at)
            stack += [(i, at), (at, j)]
    return [points[k] for k in sorted(keep)]


def on_grid(x, y):
    return GRID[0] <= x <= GRID[1] and GRID[2] <= y <= GRID[3]


def inside_scotland(lat, lon):
    """The bounds every client reads reports within."""
    return 54.5 <= lat <= 61 and -9 <= lon <= -0.5


def metres_between(lat1, lon1, lat2, lon2):
    """Haversine distance, as the client measures it."""
    r = math.radians
    a = math.sin(r(lat2 - lat1) / 2) ** 2 + math.cos(r(lat1)) * math.cos(r(lat2)) * math.sin(r(lon2 - lon1) / 2) ** 2
    return 6371000 * 2 * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1 - a)))


def geometry(wkt, centroid, point):
    """WGS84 parts for a report, or None to match its centre point only.

    The register's grid centroid must agree with its own latitude and
    longitude (`point`), every point must lie on the grid, within REACH of
    the centroid and, once converted, inside the bounds clients accept.
    Simplification stops at TOLERANCES[-1] metres. Any failure leaves the
    report with its point, never the row damaged.
    """
    try:
        if not on_grid(*centroid) or metres_between(*grid_to_wgs84(*centroid), *point) > CENTRE_AGREES:
            return None
        parts = [[p for i, p in enumerate(part) if i == 0 or p != part[i - 1]] for part in parts_of(wkt)]
        if not parts or len(parts) > MAX_PARTS:
            return None
        if any(not on_grid(x, y) or math.hypot(x - centroid[0], y - centroid[1]) > REACH for part in parts for x, y in part):
            return None
        for tolerance in (0,) + TOLERANCES:
            fitted = [simplify(p, tolerance) for p in parts] if tolerance else parts
            if sum(map(len, fitted)) <= MAX_POINTS:
                break
        else:
            return None
        if sum(math.hypot(b[0] - a[0], b[1] - a[1]) for part in fitted for a, b in zip(part, part[1:])) > MAX_LENGTH:
            return None
        out = []
        for part in fitted:
            points = [[round(v, 5) for v in grid_to_wgs84(x, y)] for x, y in part]
            if not all(inside_scotland(*p) for p in points):
                return None
            out.append([p for i, p in enumerate(points) if i == 0 or p != points[i - 1]])
        return out
    except (ValueError, ArithmeticError):
        return None


def moment(text):
    match = WHEN.fullmatch(text.strip())
    if not match:
        raise ValueError('Bad time')
    return int(datetime.strptime(match[1], '%Y-%m-%dT%H:%M:%S').replace(tzinfo=timezone.utc).timestamp())


def clean(text, limit=160):
    """Limits count UTF-16 units, as the client does."""
    text = ' '.join(text.split())
    return text if text and len(text.encode('utf-16-le')) // 2 <= limit and not CONTACT.search(text) else ''


def rows(archive, name, needed):
    info = archive.getinfo(name)
    if info.file_size > FILES[name]:
        raise ValueError('Export file too large')
    with archive.open(info) as raw:
        # A short row gets empty strings, so it is judged like any damaged row.
        reader = csv.DictReader(io.TextIOWrapper(raw, encoding='utf-8-sig', newline=''), restval='')
        if not needed <= set(reader.fieldnames or ()):
            raise ValueError('Unexpected columns in ' + name)
        yield from reader


def report(row, now):
    """(id, last update, report or None when it does not apply). Raises on damage."""
    reference, phase = ' '.join(row['ActivityReference'].split()), row['PhaseNumber'].strip()
    if not REFERENCE.fullmatch(reference) or not phase.isdigit() or len(phase) > 3:
        raise ValueError('Bad reference')
    lat, lon = float(row['Latitude']), float(row['Longitude'])
    if not (math.isfinite(lat) and math.isfinite(lon) and 54.5 <= lat <= 61 and -9 <= lon <= -0.5):
        raise ValueError('Outside Scotland')
    start, end, updated = (moment(row[k]) for k in ('StartDateTimeUTC', 'EndDateTimeUTC', 'LastUpdatedDateTimeUTC'))
    if end < start and end % DAY == 0 and end // DAY == start // DAY:
        end += DAY - 60  # an end date recorded without a time: the end of that day
    if end < start:
        raise ValueError('Ends before it starts')
    ident = f'{reference}/{int(phase)}'
    effect = EFFECTS.get(row['TrafficManagement'].strip())
    status = row['ActivityStatus'].strip()
    if not effect or end < now or start > now + HORIZON or status not in ACTIVE | PLANNED:
        return ident, updated, None
    street, town = clean(row['Street'], 80), clean(row['Town'], 60)
    place = ', '.join(p for p in (street or 'Unnamed road', town) if p)
    out = dict(id=ident, lat=lat, lon=lon, kind=effect[0], title=f'{place}: {effect[1]}')
    detail = clean(row['Location'])
    if detail:
        out['detail'] = detail
    # The works' own outline or line, when the register gives a usable one.
    centre = PAIR.fullmatch(row.get('GeometryCentroid', '').strip().removeprefix('POINT').strip(' ()'))
    shape = geometry(row.get('GeometryFull', ''), (float(centre[1]), float(centre[2])), (lat, lon)) if centre else None
    if shape:
        out['geometry'] = shape
    out.update(status='active' if status in ACTIVE else 'planned', start=start * 1000, end=end * 1000)
    return ident, updated, out


def snapshot(source, now):
    raw, modified = source()
    if not now - LIFETIME <= modified <= now + 120:
        raise ValueError('Export is stale or from the future')
    if len(raw) > MAX_ZIP or not raw.startswith(b'PK\x03\x04'):
        raise ValueError('Unexpected export')
    try:
        archive = zipfile.ZipFile(io.BytesIO(raw))
        names = set(archive.namelist())
        if not names <= set(FILES) or not {'CurrentActivities.csv', 'CompletedActivities.csv'} <= names:
            raise ValueError('Unexpected export contents')
        # A completion or cancellation ends that phase, whichever file is newer.
        ended = {(' '.join(r['ActivityReference'].split()), r['PhaseNumber'].strip())
                 for r in rows(archive, 'CompletedActivities.csv', {'ActivityReference', 'PhaseNumber'})
                 if r['ActivityReference'] and r['PhaseNumber']}
        # The newest row for each phase decides, even when it no longer applies.
        newest, total, damaged = {}, 0, 0
        for row in rows(archive, 'CurrentActivities.csv', NEEDED):
            total += 1
            try:
                if (' '.join(row['ActivityReference'].split()), row['PhaseNumber'].strip()) in ended:
                    continue
                ident, updated, item = report(row, now)
            except (ValueError, TypeError, AttributeError):
                damaged += 1
                continue
            if ident not in newest or updated >= newest[ident][0]:
                newest[ident] = (updated, item)
        kept = [item for _, item in newest.values() if item]
        if len(kept) > MAX_REPORTS:
            raise ValueError('Too many reports')
    except (zipfile.BadZipFile, UnicodeDecodeError, csv.Error, KeyError, EOFError) as e:
        raise ValueError('Damaged export') from e
    if damaged > 2 and damaged * 20 > total:
        raise ValueError('Too many damaged rows')
    year = datetime.fromtimestamp(now, timezone.utc).year
    return dict(version=1, asOf=modified * 1000, lifetime=LIFETIME * 1000, interval='daily',
                credit=f'Contains Scottish Road Works Register data, {year}. Public sector information licensed under the Open Government Licence v3.0.',
                source='https://roadworks.scot/publications/scottish-road-works-register-open-data',
                adapted=True, licence='https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/',
                coverage='Planned and current road works on Scottish public roads. Not incidents or congestion.',
                reports=kept)


def encode(data):
    """The snapshot as bytes within MAX_BYTES. Geometry is dropped from the
    largest reports first, which then match by their centre point, before
    the snapshot is refused."""
    text = lambda: json.dumps(data, ensure_ascii=False, separators=(',', ':')).encode()
    out = text()
    if len(out) > MAX_BYTES:
        # Geometry that never strays far from its point gains nothing over the
        # centre rule (75 m, against 30 m from the geometry), so it goes first.
        # Then the largest go, which lose the most precision.
        def reach(r):
            return max(metres_between(r['lat'], r['lon'], *p) for part in r['geometry'] for p in part)
        shaped = sorted((r for r in data['reports'] if 'geometry' in r),
                        key=lambda r: (reach(r) > 45, -sum(map(len, r['geometry']))))
        excess = len(out) - MAX_BYTES
        for r in shaped:
            if excess <= 0:
                break
            excess -= len(json.dumps(r['geometry'], separators=(',', ':'))) + len(',"geometry":')
            del r['geometry']
        out = text()
    if len(out) > MAX_BYTES:
        raise ValueError('Snapshot too large')
    return out


def publish(path, source, now):
    data = encode(snapshot(source, now))
    with tempfile.TemporaryDirectory(dir=path.parent) as work:
        temp = Path(work) / 'snapshot'
        with open(temp, 'wb') as out:
            out.write(data)
            out.flush()
            os.fsync(out.fileno())
        temp.chmod(0o644)
        temp.replace(path)


if __name__ == '__main__':
    publish(Path('traffic/scotland-v1.json'), fetch, int(time.time()))
