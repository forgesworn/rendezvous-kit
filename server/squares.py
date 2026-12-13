"""Join named squares and pedestrian areas to the latitude-sorted venue file."""
import gzip
import json
import sys
from pathlib import Path

from streets import anchor, clean, point


def category(tags):
    if (tags.get('access', 'yes') not in ('yes', 'public', 'permissive')
            or tags.get('foot', 'yes') not in ('yes', 'public', 'permissive', 'designated')
            or tags.get('indoor', 'no') != 'no' or tags.get('building', 'no') != 'no'):
        return None
    if tags.get('place') == 'square':
        return 'square'
    if tags.get('highway') == 'pedestrian' and tags.get('area') == 'yes':
        return 'pedestrian_area'


def areas(path):
    import osmium
    for item in osmium.FileProcessor(path).with_locations():
        name = clean(item.tags.get('name'))
        if not name:
            continue
        kind = category(item.tags)
        if not kind:
            continue
        if item.is_node() and kind == 'square' and item.location.valid():
            p = point(item)
            pin = anchor(*p, *p)
        elif item.is_way() and len(item.nodes) >= 4 and item.is_closed():
            # Use a boundary segment instead of placing the pin inside an
            # adjacent building for a concave square.
            mid = len(item.nodes) // 2
            a, b = item.nodes[mid - 1], item.nodes[mid]
            if not (a.location.valid() and b.location.valid()):
                continue
            pin = anchor(*point(a), *point(b))
        else:
            continue
        if pin:
            yield [name, kind, *pin]


def combine(venues, additions):
    rows = [row for row in venues if row[1] not in ('square', 'pedestrian_area')]
    rows.extend(list(row) for row in sorted(set(map(tuple, additions))))
    rows.sort(key=lambda row: row[2])
    return rows


def main(source, destination, *regions):
    target = Path(destination)
    if not regions or target.resolve() in [Path(p).resolve() for p in (source, *regions)]:
        raise ValueError('Use distinct input and output files and at least one region')
    with gzip.open(source, 'rt', encoding='utf8') as data:
        venues = json.load(data)
    additions = []
    for path in regions:
        region = list(areas(path))
        if not region:
            raise ValueError('No named areas in ' + path)
        print(len(region), 'named areas in', path)
        additions.extend(region)
    rows = combine(venues, additions)
    raw = json.dumps(rows, ensure_ascii=False, separators=(',', ':')).encode()
    target.write_bytes(gzip.compress(raw, compresslevel=9, mtime=0))
    print(len(rows), 'places,', target.stat().st_size, 'compressed bytes')


if __name__ == '__main__':
    main(*sys.argv[1:])
