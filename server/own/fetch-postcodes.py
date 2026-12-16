"""Download the GeoNames GB postcode file and split it into lookup packs.

Run inside the feeds container (see evenway.mjs `postcodes`). The only request
is to download.geonames.org, over https, without following redirects."""
import json
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import HTTPRedirectHandler, build_opener

URL = 'https://download.geonames.org/export/zip/GB_full.csv.zip'
LIMIT = 64 * 1024 * 1024


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def main(data_dir):
    data = Path(data_dir)
    with tempfile.TemporaryDirectory() as work:
        archive = Path(work) / 'GB_full.csv.zip'
        with build_opener(NoRedirect).open(URL, timeout=120) as response:
            if response.status != 200:
                raise SystemExit('GeoNames answered ' + str(response.status))
            body = response.read(LIMIT + 1)
        if len(body) > LIMIT:
            raise SystemExit('The postcode file is larger than expected')
        archive.write_bytes(body)
        subprocess.run([sys.executable, '-B', '/app/postcodes.py', str(archive), str(data / 'site' / 'postal')], check=True)
    stamps = data / 'stamps'
    stamps.mkdir(parents=True, exist_ok=True)
    today = datetime.now(timezone.utc).date().isoformat()
    (stamps / 'postcodes.json').write_text(json.dumps({'date': today}))


if __name__ == '__main__':
    main(sys.argv[1] if len(sys.argv) > 1 else '/data')
