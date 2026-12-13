"""Stream named road segments and explicitly numbered points from local OSM data.

Use a tags-filter extract without dependencies, then the matching original PBF.
The build host needs pyosmium. Only the selected coordinates and labels leave
this stage. A building segment is a reference point, not an entrance.
"""
import re
import sys
from array import array
from tempfile import TemporaryFile

ROADS = {'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'pedestrian',
         'living_street', 'road', 'service', 'trunk', 'footway', 'cycleway', 'track'}


def clean(value):
    if not value or len(value) > 100 or not value.isprintable():
        return None
    return ' '.join(value.split()) or None


def street(tags):
    if (tags.get('highway') in ROADS and tags.get('area') != 'yes'
            and tags.get('access') not in ('private', 'no', 'permit', 'military')):
        return clean(tags.get('name'))


def house(tags):
    road = clean(tags.get('addr:street'))
    if road:
        number = tags.get('addr:housenumber', '').strip().upper()
        if re.fullmatch(r'[0-9]{1,6}[A-Z]?', number):
            return road, number


def anchor(y1, x1, y2, x2):
    y, x = (y1 + y2) // 2, (x1 + x2) // 2
    if 4950000 <= y <= 6110000 and -1080000 <= x <= 210000:
        return y, x


def point(node):
    return round(node.location.lat * 1e5), round(node.location.lon * 1e5)


def emit(label, number, pin):
    if pin:
        print(label, number, *pin, sep='\t')


def extract(filtered, original):
    import osmium
    ids = array('q')
    with TemporaryFile(mode='w+', encoding='utf8') as refs:
        for item in osmium.FileProcessor(filtered):
            address = house(item.tags)
            if item.is_node():
                if address and item.location.valid():
                    p = point(item)
                    emit(*address, anchor(*p, *p))
                continue
            if not item.is_way() or len(item.nodes) < 2:
                continue
            label = street(item.tags)
            if not address and not label:
                continue
            middle = len(item.nodes) // 2
            first, second = item.nodes[middle - 1].ref, item.nodes[middle].ref
            ids.extend((first, second))
            if label:
                print(first, second, label, '', sep='\t', file=refs)
            if address:
                print(first, second, *address, sep='\t', file=refs)

        print(len(ids), 'node references', file=sys.stderr)
        # A sparse index avoids allocating by the highest OSM node identifier.
        wanted = osmium.filter.IdFilter(ids)
        del ids
        locations = osmium.index.create_map('sparse_mem_array')
        for node in osmium.FileProcessor(original, osmium.osm.NODE).with_filter(wanted):
            if node.location.valid():
                locations.set(node.id, node.location)
        print(locations.used_memory(), 'index bytes', file=sys.stderr)
        refs.seek(0)
        missing = 0
        for line in refs:
            a, b, label, number = line.rstrip('\n').split('\t')
            try:
                first = locations.get(int(a))
                second = locations.get(int(b))
            except KeyError:
                missing += 1
                continue
            emit(label, number, anchor(round(first.lat * 1e5), round(first.lon * 1e5),
                                       round(second.lat * 1e5), round(second.lon * 1e5)))
        print(missing, 'missing segments', file=sys.stderr)


if __name__ == '__main__':
    extract(*sys.argv[1:])
