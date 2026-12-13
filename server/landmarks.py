"""Enrich the fixed directory with named landmarks and local alternate titles.

Read the typed Protomaps source list and the matching Geofabrik PBFs. Keep all
identifiers, raw tags and intermediate files off the public server.
"""
import gzip
import json
import re
import sys
from pathlib import Path

from entrances import restricted
from streets import anchor, clean, point

LANGUAGES = ('en', 'cy', 'ga', 'gd', 'kw', 'sco', 'gv')
NAMES = ('official_name', 'alt_name', 'loc_name', 'short_name', *('name:' + k for k in LANGUAGES))
TOURISM = ('artwork', 'zoo', 'theme_park', 'aquarium')
HISTORIC = ('monument', 'castle')


def aliases(tags, name):
    """Keep a bounded list of names from this object. Never follow a URL."""
    result = []
    seen = {name.casefold()}

    def add(value):
        title = clean(value)
        if (title and 2 <= len(title) <= 80 and title.casefold() not in seen
                and not any(c in title for c in ':#@<>') and len(result) < 8):
            result.append(title)
            seen.add(title.casefold())

    for key in NAMES:
        for value in tags.get(key, '').split(';'):
            add(value)
    # The local language article title can be the familiar name. Exclude
    # category pages, anchors and unrelated titles such as the artist's name.
    lang, _, title = tags.get('wikipedia', '').partition(':')
    if lang in LANGUAGES:
        words = set(re.findall(r'\w{3,}', name.casefold())) - {'the', 'and', 'for'}
        title = title.replace('_', ' ')
        if words.intersection(re.findall(r'\w{3,}', title.casefold())):
            add(title)
    return result


def category(tags):
    if restricted(tags) or tags.get('indoor', 'no') != 'no':
        return None
    if tags.get('tourism') == 'artwork' and tags.get('artwork_type') == 'statue':
        return 'statue'
    if tags.get('tourism') in TOURISM:
        return tags.get('tourism')
    if tags.get('historic') in HISTORIC:
        return tags.get('historic')


def segment(points):
    """Reference the middle of a mapped segment. Do not infer an entrance."""
    return anchor(*points[0], *points[-1])


def labelled(row, titles):
    if not titles:
        return row
    return row + [None] * (6 - len(row)) + [titles]


def enrich(venues, sources, titles, additions):
    refs = {tuple(row[:4]): row[4] for row in sources}
    rows = []
    for item in venues:
        if item[1] in TOURISM + HISTORIC + ('statue',):
            continue
        row = item[:6]
        while row[-1] is None:
            row.pop()
        key = tuple(row[:4])
        if key not in refs and row[1] not in ('square', 'pedestrian_area'):
            raise ValueError('The source directory does not match these venues')
        rows.append(labelled(row, titles.get(refs.get(key))))
    unique = {tuple(row[:4]): row for row in additions}
    rows.extend(unique[key] for key in sorted(unique))
    rows.sort(key=lambda row: row[2])
    return rows


def extract(path, wanted, titles):
    import osmium as osm
    ways = []
    additions = []
    ids = set()
    tags = osm.filter.KeyFilter('tourism', 'historic', 'wikipedia', *NAMES)
    for item in osm.FileProcessor(path).with_filter(tags):
        t = item.tags
        name = clean(t.get('name') or t.get('name:en'))
        if not name:
            continue
        ref = item.type_str() + str(item.id)
        if ref in wanted:
            if wanted[ref] == name and not restricted(t):
                names = aliases(t, name)
                if names:
                    titles[ref] = names
            continue
        kind = category(t)
        if not kind:
            continue
        names = aliases(t, name)
        if item.is_node() and item.location.valid():
            pin = segment([point(item)])
            if pin:
                additions.append(labelled([name, kind, *pin], names))
        elif item.is_way() and len(item.nodes) >= 2:
            i = len(item.nodes) // 2
            a, b = item.nodes[i - 1].ref, item.nodes[i].ref
            ids.update((a, b))
            ways.append((name, kind, a, b, names))
    # Only keep the two node locations per way required by the display pins.
    positions = {}
    if ids:
        for node in osm.FileProcessor(path, osm.osm.NODE).with_filter(osm.filter.IdFilter(ids)):
            if node.location.valid():
                positions[node.id] = point(node)
    for name, kind, a, b, names in ways:
        if a in positions and b in positions:
            pin = segment([positions[a], positions[b]])
            if pin:
                additions.append(labelled([name, kind, *pin], names))
    return additions


def main(directory, sources, output, *regions):
    target = Path(output)
    if not regions or target.resolve() in [Path(p).resolve() for p in (directory, sources, *regions)]:
        raise ValueError('Use separate input and output paths and at least one region')
    with gzip.open(sources, 'rt', encoding='utf8') as data:
        records = json.load(data)
    wanted = {ref: name for name, _, _, _, ref in records if ref}
    additions, titles = [], {}
    for path in regions:
        new = extract(path, wanted, titles)
        if not new:
            raise ValueError('No landmarks in ' + path)
        print(len(new), 'landmarks in', path, flush=True)
        additions.extend(new)
    with gzip.open(directory, 'rt', encoding='utf8') as data:
        rows = enrich(json.load(data), records, titles, additions)
    raw = json.dumps(rows, ensure_ascii=False, separators=(',', ':')).encode()
    target.write_bytes(gzip.compress(raw, compresslevel=9, mtime=0))
    print(len(rows), 'places,', sum(len(row[6]) for row in rows if len(row) > 6),
          'alternate names,', target.stat().st_size, 'bytes')


if __name__ == '__main__':
    main(*sys.argv[1:])
