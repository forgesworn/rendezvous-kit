"""Refresh a fixed, country-wide bulletin. No traveller input or queries."""
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
import json
from pathlib import Path
import re
import tempfile
import time
from urllib.request import build_opener, HTTPRedirectHandler
from xml.etree import ElementTree as ET

NAMES = {'incidents-events': 'Incidents and Events', 'roadworks': 'Roadworks'}
MAX_BYTES = 512 * 1024
STAMP = r'(\d\d?/\d\d?/\d{4} \d\d?:\d\d)'


class FixedFeeds(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def fetch(kind):
    url = f'https://traffic.wales/feeds/{kind}/rss.xml'
    with build_opener(FixedFeeds).open(url, timeout=15) as response:
        date = parsedate_to_datetime(response.headers['Last-Modified'])
        if response.status != 200 or not date.tzinfo:
            raise ValueError('Missing publication time')
        return response.read(4 * MAX_BYTES + 1), int(date.timestamp())


def report(item, kind):
    point = item.findtext('{http://www.georss.org/georss}point', '')
    lat, lon = map(float, point.split())
    title = ' '.join(item.findtext('title', '').split()).strip(' :')
    if (not 51 <= lat <= 54 or not -6 <= lon <= -2 or not 1 <= len(title) <= 500
            or re.search(r'[@<>]|https?://|\b(?:0|\+44)(?:[ ()-]*\d){9,11}\b', title, re.I)):
        raise ValueError('Unexpected report')
    # Keep directions, nightly windows and other qualifications intact.
    # Extract only the publisher's time fields from the free-form description.
    description = ' '.join(item.findtext('description', '').split())
    dates = re.search(r'Start time: *' + STAMP + r' *, *End Date: *' + STAMP, description, re.I)
    times = ''
    if dates:
        times = ' – '.join(datetime.strptime(s, '%d/%m/%Y %H:%M').strftime('%d/%m/%Y %H:%M')
                           for s in dates.groups())
    return dict(lat=lat, lon=lon, kind=kind, title=title, times=times)


def snapshot(source, now):
    reports = []
    oldest = now
    for key, name in NAMES.items():
        raw, modified = source(key)
        if (not now - 900 <= modified <= now + 120 or len(raw) > 4 * MAX_BYTES
                or b'<!DOCTYPE' in raw.upper()):
            raise ValueError('Unexpected feed or publication time')
        channel = ET.fromstring(raw.decode('utf-8')).find('channel')
        if channel is None or channel.findtext('title') != 'Traffic Wales RSS for ' + name:
            raise ValueError('Wrong feed')
        oldest = min(oldest, modified)
        kind = 'works' if key == 'roadworks' else 'event'
        for item in channel.findall('item'):
            reports.append(report(item, kind))
            if len(reports) > 1000:
                raise ValueError('Too many reports')
    year = datetime.fromtimestamp(now, timezone.utc).year
    return dict(version=1, asOf=int(oldest)*1000, credit=f'Traffic Wales © Crown copyright {year}',
                source='https://traffic.wales/rss', adapted=True,
                licence='https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/',
                reports=reports)


def publish(path, source, now):
    data = json.dumps(snapshot(source, now), ensure_ascii=False, separators=(',', ':')).encode()
    if len(data) > MAX_BYTES:
        raise ValueError('Bulletin too large')
    with tempfile.TemporaryDirectory(dir=path.parent) as work:
        temp = Path(work) / 'bulletin'
        temp.write_bytes(data)
        temp.chmod(0o644)
        temp.replace(path)


if __name__ == '__main__':
    publish(Path('traffic/wales-v1.json'), fetch, int(time.time()))
