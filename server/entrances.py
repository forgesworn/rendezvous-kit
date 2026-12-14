"""Join typed venue identifiers to tagged doors in local OpenStreetMap extracts.

Usage: python3 entrances.py sources.json.gz venues.json.gz REGION.osm.pbf [...]
Only the build host needs pyosmium. No network access or spatial guessing.
"""
import gzip
import json
import math
import sys
from array import array
from collections import defaultdict
from pathlib import Path

OPEN = {'yes', 'public', 'customers', 'permissive', 'designated', 'official'}
ALLOWED = OPEN | {None}
PRIORITY = {'main': 0, 'entrance': 1, 'gate': 2}


def restricted(tags):
    return (any(tags.get(k) not in ALLOWED for k in ('access', 'foot', 'access:foot'))
            or any(tags.get(k) for k in ('access:conditional', 'foot:conditional', 'locked:conditional'))
            or any(tags.get(k) not in (None, 'no') for k in ('locked', 'disused', 'construction', 'abandoned'))
            or tags.get('level') not in (None, '0'))


def kind(tags):
    if restricted(tags) or tags.get('exit_only') == 'yes':
        return None
    if tags.get('door') == 'no' or tags.get('barrier') not in (None, 'no', 'gate', 'entrance'):
        return None
    if tags.get('barrier') == 'gate' and not (tags.get('foot') in OPEN or tags.get('access') in OPEN):
        return None
    entry = tags.get('entrance')
    if entry == 'main':
        return 'main'
    if entry in ('yes', 'secondary'):
        return 'entrance'
    if entry is None and tags.get('barrier') == 'gate':
        return 'gate'
    return None


def collect(rows, read, outlines=None, pins=None):
    """Follow outer members and node references. Never infer ownership from proximity."""
    wanted = {'w': {}, 'r': {}}
    for name, _, _, _, ref in rows:
        if ref and ref[0] in wanted:
            wanted[ref[0]][int(ref[1:])] = name

    def matches(obj, key):
        return wanted[key].get(obj.id) in {
            (obj.tags.get(k) or '').strip()[:100] for k in ('name', 'name:en')
        }

    outer = defaultdict(list)
    parts = defaultdict(list)
    needed = set()
    for relation in read('r', wanted['r']):
        if not matches(relation, 'r') or restricted(relation.tags):
            continue
        ref = 'r' + str(relation.id)
        for m in relation.members:
            if m.type == 'w' and m.role in ('outer', 'outline'):
                outer[m.ref].append(ref)
            if m.type == 'n' and m.role == 'entrance':
                parts[ref].append([m.ref])
                needed.add(m.ref)

    for way in read('w', wanted['w'].keys() | outer.keys()):
        if restricted(way.tags):
            continue
        refs = list(outer.get(way.id, ()))
        if matches(way, 'w'):
            refs.append('w' + str(way.id))
        if refs:
            ids = array('Q', (point.ref for point in way.nodes))
            needed.update(ids)
            for ref in refs:
                parts[ref].append(ids)

    positions = {}
    doors = {}
    for node in read('n', needed):
        positions[node.id] = (round(node.location.lat * 1e5), round(node.location.lon * 1e5))
        if 'entrance' in node.tags or 'barrier' in node.tags:
            entry = kind(node.tags)
            if entry:
                doors[node.id] = entry

    hits = defaultdict(set)
    for ref, lines in parts.items():
        for line in lines:
            for i in line:
                if i in doors:
                    hits[ref].add((*positions[i], doors[i]))
        if pins is not None:
            # Use the middle segment of the longest complete outer way.
            # Explicit entrance members are singletons, never an outline.
            line = max((line for line in lines if len(line) > 1 and
                        all(i in positions for i in line)), key=len, default=None)
            if line:
                i = len(line) // 2
                a, b = positions[line[i - 1]], positions[line[i]]
                pins[ref] = ((a[0] + b[0]) // 2, (a[1] + b[1]) // 2)
        if outlines is None or ref not in hits or sum(map(len, lines)) > 512:
            continue
        # Never bridge gaps in the source or turn an inner courtyard into an entrance.
        if all(i in positions for line in lines for i in line):
            geometry = [[positions[i] for i in line] for line in lines if len(line) > 1]
            if geometry:
                outlines[ref] = geometry
    return hits


def encode_outline(lines, y, x):
    """Use the overview's signed deltas, relative to the venue pin in E5 units."""
    digits = []
    def number(value):
        n = -2 * value - 1 if value < 0 else 2 * value
        while n >= 32:
            digits.append(chr(95 + n % 32))
            n >>= 5
        digits.append(chr(63 + n))

    lat, lon = y, x
    segments = 0
    for line in lines:
        for j, (v, u) in enumerate(line):
            if abs(u - x) > 5000 or abs(v - y) > 5000:
                return None
            if j and (v, u) == (lat, lon):
                continue
            number(2 * (u - lon) + (j == 0))
            number(v - lat)
            if j:
                segments += 1
            lat, lon = v, u
    return ''.join(digits) if segments else None


def pack(rows, hits, outlines=None):
    """Keep four columns for unmatched venues. Strip source IDs and all raw tags."""
    result = []
    for name, category, y, x, ref in rows:
        row = [name, category, y, x]
        points = {}
        for lat, lon, entry in hits.get(ref, ()):
            metres = 1.112 * math.hypot(lat - y, (lon - x) * math.cos(math.radians(y / 1e5)))
            if metres > 1000 or not (4950000 <= lat <= 6110000 and -1080000 <= lon <= 210000):
                continue
            key = (lat, lon)
            rank = (PRIORITY[entry], metres, lat, lon, entry)
            points[key] = min(rank, points.get(key, rank))
        # A main entrance at the pin and a second main elsewhere must
        # never turn into an automatic selection of the second one.
        pin = points.pop((y, x), None)
        if points:
            choices = [list(point[2:]) for point in sorted(points.values())[:8]]
            if pin and pin[4] == 'main':
                for choice in choices:
                    if choice[2] == 'main':
                        choice[2] = 'entrance'
            row.append(choices)
            if outlines and ref in outlines:
                outline = encode_outline(outlines[ref], y, x)
                if outline:
                    row.append(outline)
        result.append(row)
    return result


def extract(path, rows, outlines, pins=None):
    import osmium
    types = {'n': osmium.osm.NODE, 'w': osmium.osm.WAY, 'r': osmium.osm.RELATION}

    def read(key, ids):
        source = osmium.FileProcessor(path, types[key])
        return source.with_filter(osmium.filter.IdFilter(ids))

    return collect(rows, read, outlines, pins)


def main(source, destination, *regions):
    if not regions or Path(destination).resolve() in [Path(p).resolve() for p in (source, *regions)]:
        raise ValueError('Supply distinct input and output paths and at least one region')
    with gzip.open(source, 'rt', encoding='utf8') as data:
        rows = json.load(data)
    hits = defaultdict(set)
    outlines = {}
    for path in regions:
        found = extract(path, rows, outlines)
        print(len(found), 'matched venues in', path, flush=True)
        if not found:
            raise ValueError('No venue matches in ' + path)
        for ref, items in found.items():
            hits[ref].update(items)
    output = pack(rows, hits, outlines)
    counts = [len(row[4]) for row in output if len(row) >= 5]
    if not counts:
        raise ValueError('No entrances within bounds')
    raw = json.dumps(output, ensure_ascii=False, separators=(',', ':')).encode()
    Path(destination).write_bytes(gzip.compress(raw, compresslevel=9, mtime=0))
    print(len(output), 'places,', len(counts), 'with', sum(counts), 'mapped entrances,',
          sum(len(row) == 6 for row in output), 'outlines')


if __name__ == '__main__':
    main(*sys.argv[1:])
