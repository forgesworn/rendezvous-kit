"""Fetch the fixed Transport for Greater Manchester GTFS export and pack it.

Run inside the feeds container. The only request is to odata.tfgm.com over
https, without following redirects. A failed or stale download leaves the
previous file in place; the planner treats a pack older than 72 hours as
expired, and the service stops offering it."""
import json
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import HTTPRedirectHandler, build_opener

URL = 'https://odata.tfgm.com/opendata/downloads/TfGMgtfsnew.zip'
LIMIT = 160_000_000


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def main(data_dir):
    data = Path(data_dir)
    target = data / 'site' / 'timetable'
    target.mkdir(parents=True, exist_ok=True)
    # Work beside the target, on the same disk, so the final rename cannot cross filesystems (the container's /tmp is separate).
    with tempfile.TemporaryDirectory(dir=target, prefix='.build.') as work:
        work = Path(work)
        with build_opener(NoRedirect).open(URL, timeout=240) as response:
            if response.status != 200:
                raise SystemExit('TfGM answered ' + str(response.status))
            body = response.read(LIMIT + 1)
            modified = response.headers['Last-Modified']
        if len(body) > LIMIT:
            raise SystemExit('The timetable export is larger than expected')
        (work / 'feed.zip').write_bytes(body)
        (work / 'headers').write_text('Last-Modified: ' + str(modified) + '\n')
        subprocess.run([sys.executable, '-B', str(Path(__file__).resolve().parent.parent / 'manchester.py'), str(work / 'feed.zip'), str(work / 'edition.gz'), str(work / 'headers')], check=True)
        (work / 'edition.gz').chmod(0o644)
        (work / 'edition.gz').replace(target / 'greater-manchester-v1.json.gz')
    stamps = data / 'stamps'
    stamps.mkdir(parents=True, exist_ok=True)
    (stamps / 'timetable.json').write_text(json.dumps({'date': datetime.now(timezone.utc).isoformat()}))


if __name__ == '__main__':
    main(sys.argv[1] if len(sys.argv) > 1 else '/data')
