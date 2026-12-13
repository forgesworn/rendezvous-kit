"""Build the public place index from GeoNames cities15000.zip and Natural Earth 110m land."""
import gzip
import json
import sys
import zipfile
from pathlib import Path

out = Path('docs/map')
out.mkdir(exist_ok=True)
with zipfile.ZipFile(sys.argv[1]) as archive:
    rows = [line.decode().split('\t') for line in archive.open('cities15000.txt')]
rows.sort(key=lambda row: -int(row[14]))
places = [[r[1],r[8],float(r[4]),float(r[5])] for r in rows
          if not r[1].casefold().endswith(' home')]
data = json.dumps(places, ensure_ascii=False, separators=(',', ':')).encode()
(out / 'cities.json.gz').write_bytes(gzip.compress(data, mtime=0))
land = json.loads(Path(sys.argv[2]).read_text())
for feature in land['features']:
    feature['properties'] = {}
(out / 'land.json').write_text(json.dumps(land,separators=(',', ':'))+'\n')
