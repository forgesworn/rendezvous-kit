"""Supplement the fixed directory with named public destinations from local PBFs.

Read the same source editions as landmarks.py. No network calls. Keep typed
identifiers private and retain the existing rules for access and entrances.
"""
import gzip
import json
import math
import sys
from collections import defaultdict
from pathlib import Path

from entrances import extract, pack, restricted
from landmarks import aliases, labelled
from streets import anchor, clean, point

KINDS = {
    'tourism': ('gallery', 'museum', 'attraction'),
    'amenity': ('marketplace', 'arts_centre', 'music_venue', 'events_venue',
                'conference_centre', 'exhibition_centre', 'townhall', 'ferry_terminal'),
    'leisure': ('stadium',),
    'shop': ('mall',),
}


def category(tags):
    if restricted(tags) or tags.get('indoor', 'no') != 'no':
        return None
    for key, values in KINDS.items():
        if tags.get(key) in values:
            return tags.get(key)


def extend(rows, titles, join):
    """Resolve locations from the same features used to match their doors."""
    outlines, pins = {}, {}
    hits = join(rows, outlines, pins)
    located = []
    for name, kind, y, x, ref in rows:
        pin = (y, x) if y is not None else pins.get(ref)
        if pin and anchor(*pin, *pin):
            located.append([name, kind, *pin, ref])
    return [labelled(row, titles.get(source[4]))
            for row, source in zip(pack(located, hits, outlines), located)]


def scan(path):
    import osmium as osm
    pairs = [(k, v) for k, values in KINDS.items() for v in values]
    rows, titles = [], {}
    for obj in osm.FileProcessor(path).with_filter(osm.filter.TagFilter(*pairs)):
        tags = obj.tags
        name = clean(tags.get('name') or tags.get('name:en'))
        kind = category(tags)
        if not name or not kind:
            continue
        pin = (None, None)
        if obj.is_node():
            if not obj.location.valid():
                continue
            pin = point(obj)
        ref = obj.type_str() + str(obj.id)
        rows.append([name, kind, *pin, ref])
        titles[ref] = aliases(tags, name)
    print(len(rows), 'candidates from', Path(path).name, flush=True)
    return extend(rows, titles, lambda *args: extract(path, *args))


def combine(venues, additions):
    """Prefer existing matches and then richer geometry for nearby namesakes."""
    by_name = defaultdict(list)
    names = {row[0].casefold() for row in additions}
    result = list(venues)
    for row in venues:
        key = row[0].casefold()
        if key in names:
            by_name[key].append(row)
    for row in sorted(additions, key=lambda r: (not (len(r) > 4 and r[4]), -len(r), *r[:4])):
        name, _, y, x = row[:4]
        same = by_name[name.casefold()]
        scale = math.cos(math.radians(y / 1e5))
        if any(1.112 * math.hypot(y - v[2], (x - v[3]) * scale) <= 150 for v in same):
            continue
        same.append(row)
        result.append(row)
    result.sort(key=lambda row: row[2])
    return result


def main(source, destination, *paths):
    if not paths or Path(destination).resolve() in [Path(p).resolve() for p in (source, *paths)]:
        raise ValueError('Supply distinct paths and at least one region')
    additions = []
    for path in paths:
        extra = scan(path)
        if not extra:
            raise ValueError('No matches in ' + path)
        additions.extend(extra)
    with gzip.open(source, 'rt', encoding='utf8') as f:
        venues = json.load(f)
    output = combine(venues, additions)
    raw = json.dumps(output, ensure_ascii=False, separators=(',', ':')).encode()
    Path(destination).write_bytes(gzip.compress(raw, compresslevel=9, mtime=0))
    print(len(output) - len(venues), 'new destinations,', len(output), 'total')


if __name__ == '__main__':
    main(*sys.argv[1:])
