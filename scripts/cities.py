"""Build the public place index from GeoNames cities15000, country dumps and Natural Earth land."""
import gzip
import json
import sys
import zipfile
from pathlib import Path

out = Path('docs/map')
out.mkdir(exist_ok=True)
with zipfile.ZipFile(sys.argv[1]) as archive:
    rows = [line.decode().split('\t') for line in archive.open('cities15000.txt')]
# Retain real settlements, including small towns, villages and districts.
for country in sys.argv[3:]:
    with zipfile.ZipFile(country) as archive:
        key = Path(country).stem.upper()
        settlements = (line.decode().split('\t') for line in archive.open(key + '.txt'))
        rows = [r for r in rows if r[8] != key]
        rows.extend(r for r in settlements if r[6] == 'P' and r[7] in {
            'PPL', 'PPLX', 'PPLA', 'PPLA2', 'PPLA3', 'PPLA4', 'PPLC', 'PPLL'
        })
rows.sort(key=lambda row: -int(row[14]))
places = [[r[1],r[8],float(r[4]),float(r[5])] for r in rows
          if not r[1].casefold().endswith(' home')]
data = json.dumps(places, ensure_ascii=False, separators=(',', ':')).encode()
(out / 'cities.json.gz').write_bytes(gzip.compress(data, mtime=0))
land = json.loads(Path(sys.argv[2]).read_text())
for feature in land['features']:
    feature['properties'] = {}
(out / 'land.json').write_text(json.dumps(land,separators=(',', ':'))+'\n')
