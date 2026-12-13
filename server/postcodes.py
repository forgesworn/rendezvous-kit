"""Split GeoNames GB_full.csv.zip into lookup packs by postcode area."""
import gzip
import json
import re
import sys
import zipfile
from collections import defaultdict
from pathlib import Path

packs = defaultdict(list)
with zipfile.ZipFile(sys.argv[1]) as source:
    for line in source.open('GB_full.txt'):
        row = line.decode().split('\t')
        area = re.match(r'^([A-Z]{1,2})\d', row[1])
        if area and row[9] and row[10]:
            packs[area[1]].append([row[1], row[2], float(row[9]), float(row[10])])
out = Path(sys.argv[2])
out.mkdir(exist_ok=True, parents=True)
for area, rows in packs.items():
    data = json.dumps(rows, ensure_ascii=False, separators=(',', ':')).encode()
    (out / (area + '.json.gz')).write_bytes(gzip.compress(data, compresslevel=6, mtime=0))
print(len(packs), 'postcode areas',sum(map(len,packs.values())), 'postcodes')
