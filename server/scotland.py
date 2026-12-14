"""Refresh a fixed, country-wide Scottish road works snapshot once a day.

Reads the Scottish Road Works Register open data export (OGL v3). No
traveller input or queries reach the publisher. Only structured fields are
kept: free-text descriptions, promoters and geometry are dropped.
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
csv.field_size_limit(MAX_CURRENT)  # full geometry columns are long; they are read and dropped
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


def publish(path, source, now):
    data = json.dumps(snapshot(source, now), ensure_ascii=False, separators=(',', ':')).encode()
    if len(data) > MAX_BYTES:
        raise ValueError('Snapshot too large')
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
