"""Compile an OSM extract into a compact, regional pedestrian network."""
from array import array
import gzip
import json
import math
from pathlib import Path
import struct
import sys

PUBLIC = {"yes", "permissive", "designated", "official"}
STREETS = {"primary", "secondary", "tertiary", "residential", "living_street", "unclassified", "service"}
PATHS = {"pedestrian", "path", "footway", "steps", "bridleway", "track"}
BARRIERS = {"bollard", "block", "cycle_barrier", "entrance", "kerb", "stile", "kissing_gate", "swing_gate",
            "lift_gate", "gate", "no", "cattle_grid", "bus_trap"}


def access(t):
    return (t.get("foot", t.get("access", "yes")) in PUBLIC and
            not any(k in t for k in ("foot:conditional", "access:conditional", "opening_hours")) and
            t.get("locked") != "yes" and t.get("ford", "no") == "no")


def blocked(t):
    return not access(t) or ("barrier" in t and t["barrier"] not in BARRIERS)


def profile(t):
    kind = t.get("highway")
    if not access(t) or t.get("area") == "yes" or t.get("construction") or t.get("proposed"):
        return None
    if t.get("sidewalk") == "separate" or t.get("footway") == "proposed":
        return None
    if kind in ("cycleway", "trunk", "trunk_link") and t.get("foot") in PUBLIC:
        kind = "footway"
    if t.get("railway") == "platform" or t.get("public_transport") == "platform":
        kind = "footway"
    if kind not in STREETS | PATHS:
        return None
    if kind in STREETS and t.get("sidewalk") in ("none", "no") and kind in ("primary", "secondary"):
        return None
    if t.get("service") == "driveway" and t.get("foot") not in PUBLIC:
        return None
    direct = t.get("oneway:foot", t.get("foot:oneway", "no"))
    if direct not in ("yes", "no", "-1", "1", "0", "true", "false"):
        return None
    forward = direct not in ("-1",) and t.get("foot:forward") != "no"
    backward = direct not in ("yes", "1", "true") and t.get("foot:backward") != "no"
    if not forward and not backward:
        return None
    name = " ".join(t.get("name", "").split())[:80]
    return name if name.isprintable() else "", kind == "steps", forward, backward


def varint(buf, n):
    while n >= 128:
        buf.append((n & 127) | 128)
        n >>= 7
    buf.append(n)


def zigzag(n):
    return 2 * n if n >= 0 else -2 * n - 1


class Network:
    def __init__(self):
        self.ids = {}
        self.names = {"": 0}
        self.lat, self.lon, self.first = array("i"), array("i"), array("i")
        self.to, self.flags, self.link = array("I"), array("I"), array("i")

    def vertex(self, ref, y, x):
        if ref is not None and ref in self.ids:
            return self.ids[ref]
        index = len(self.lat)
        if ref is not None:
            self.ids[ref] = index
        self.lat.append(y)
        self.lon.append(x)
        self.first.append(-1)
        return index

    def edge(self, u, v, tags):
        self.link.append(self.first[u])
        self.first[u] = len(self.to)
        self.to.append(v)
        self.flags.append(tags)

    def way(self, points, details):
        name, steps, forward, backward = details
        tags = 8 * self.names.setdefault(name, len(self.names)) + 4 * int(steps)
        u = None
        for point in points:
            if point is None:  # An excluded node or an extract boundary breaks the path.
                u = None
                continue
            v = self.vertex(*point)
            if u is not None and v != u:
                y, x = self.lat[u], self.lon[u]
                dy, dx = self.lat[v] - y, self.lon[v] - x
                # Ensure an endpoint is in an adjacent search cell when snapping.
                sections = max(1, math.ceil(max(abs(dy), abs(dx)) / 45))
                if sections > 1000:
                    raise ValueError("Unreasonable edge length")
                for i in range(1, sections + 1):
                    w = v if i == sections else self.vertex(None, round(y+dy*i/sections), round(x+dx*i/sections))
                    self.edge(u, w, tags + int(forward) + 2 * int(backward))
                    self.edge(w, u, tags + int(backward) + 2 * int(forward))
                    u = w
            u = v

    def pack(self, source):
        # 0.001 by 0.002 degrees. Clients index this order without allocating per-vertex objects.
        def key(i):
            y, x = self.lat[i], self.lon[i]
            return (y//100, x//200, y, x)
        order = sorted((i for i, k in enumerate(self.first) if k >= 0), key=key)
        remap = array("I", [0]) * len(self.lat)
        for n, i in enumerate(order):
            remap[i] = n
        meta = json.dumps({
            "vertices": len(order), "arcs": len(self.to), "names": list(self.names),
            "source": source, "attribution": "© OpenStreetMap contributors",
            "licence": "https://opendatacommons.org/licenses/odbl/1-0/",
        }, separators=(",", ":"), ensure_ascii=False).encode()
        out = bytearray(b"FPK1" + struct.pack("<4I", len(meta), len(order), len(self.to), len(self.names)) + meta)
        y = x = 0
        for n, i in enumerate(order):
            varint(out, zigzag(self.lat[i]-y))
            varint(out, zigzag(self.lon[i]-x))
            y, x = self.lat[i], self.lon[i]
            edges = []
            j = self.first[i]
            while j != -1:
                edges.append((remap[self.to[j]]-n, self.flags[j]))
                j = self.link[j]
            varint(out, len(edges))
            for delta, flags in edges:
                varint(out, zigzag(delta))
                varint(out, flags)
        if len(out) > 48000000 or len(order) > 2500000 or len(self.to) > 6000000:
            raise ValueError("Network too large")
        return gzip.compress(out, compresslevel=8, mtime=0)


def crop(source, region, ways):
    """Keep local nodes and every walking candidate touching this region."""
    import osmium
    nodes = set()
    with osmium.SimpleWriter(region) as out:
        for node in osmium.FileProcessor(source, osmium.osm.NODE):
            loc = node.location
            if 53.27 <= loc.lat <= 53.73 and -2.79 <= loc.lon <= -1.91:
                out.add_node(node)
                nodes.add(node.id)
    with osmium.SimpleWriter(ways) as out:
        keys = osmium.filter.KeyFilter("highway", "railway", "public_transport")
        for way in osmium.FileProcessor(source, osmium.osm.WAY).with_filter(keys):
            candidate = ("highway" in way.tags or way.tags.get("railway") == "platform" or
                         way.tags.get("public_transport") == "platform")
            if candidate and any(n.ref in nodes for n in way.nodes):
                out.add_way(way)


def build(region, ways, target, source):
    import osmium
    # Read ways first to keep the location table bounded by the walking network.
    needed = set()
    for way in osmium.FileProcessor(str(ways), osmium.osm.WAY):
        if profile(dict(way.tags)):
            needed.update(n.ref for n in way.nodes)
    coords = {}
    for node in osmium.FileProcessor(str(region), osmium.osm.NODE):
        if node.id in needed and not blocked(dict(node.tags)):
            coords[node.id] = (node.id, round(node.location.lat * 1e5), round(node.location.lon * 1e5))
    del needed
    net = Network()
    for way in osmium.FileProcessor(str(ways), osmium.osm.WAY):
        info = profile(dict(way.tags))
        if info:
            net.way((coords.get(n.ref) for n in way.nodes), info)
    del coords
    net.ids.clear()
    packed = net.pack(source)
    print(len(net.lat), "nodes", len(net.to), "arcs", len(net.names)-1, "names", len(packed), "bytes")
    if not net.to or len(packed) > 16000000:
        raise ValueError("Unexpected pack size")
    target.write_bytes(packed)


if __name__ == "__main__":
    if sys.argv[1] == "crop":
        crop(Path(sys.argv[2]), Path(sys.argv[3]), Path(sys.argv[4]))
    else:
        build(Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3]), sys.argv[4])
