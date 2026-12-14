# Footpath Kit

Search a local walking network without a routing server. The ES module and Rust crate have zero runtime dependencies. Both take decompressed FPK1 bytes. The host chooses the data source and handles provenance, credits, decompression and expiry.

```js
import { openFootpaths } from '@forgesworn/footpath-kit'

const footpaths = openFootpaths(bytes)
const [walk] = footpaths.routes(origin, [destination])
const distances = footpaths.routes(destination, stops, { reverse: true, geometry: false })
```

Pins use numeric lat and lon in degrees. The search returns one result per other pin in input order. A null entry means no usable path within the limit. The default limit is 1,100 metres and the maximum is 5,000 metres. Reverse searches end at the shared pin. Each query uses one bounded Dijkstra search across all the other pins. Keep the loaded network for repeated searches.

Walk length in metres includes the two short straight connections to the nearest edges, each under 35 metres. The first and last segments of the [longitude, latitude] coordinates are these estimated gaps. The gaps field rounds each length to the nearest metre. The via list includes available street names in walking order. The steps flag reflects tagged stairways. With geometry set to false only metres are returned.

For a small background map, call `footpaths.nearby(walk.coordinates)`. The result includes a local names array and a flat Int32Array of segments. Each five integers give start longitude, start latitude, end longitude, end latitude in hundred-thousandths of a degree and a name index. The result is limited to 6,000 segments and omits travel directions. Use it only for display.

The Rust implementation in `rust/` supports distance queries with the same pin and limit conventions. `Network::open` returns None for malformed graph records. `Network::distances` returns a vector of optional whole metres. It skips the display metadata. Read the data credits separately. Native platforms can keep one read-only network across queries.

## Limits

The nearest edge is a mapping approximation. Off-network connections may cross walls or water. Crossings, gates, pavements and platform entrances can be incomplete. No live closures, gradient, step-free guarantee or indoor routing. Coincident pins need no walking. The local projection is for short walks within a region away from the poles and date line.

## Network format

FPK1 begins with four ASCII bytes, then four little-endian unsigned 32-bit values giving metadata length, vertex count, arc count and number of street names. UTF-8 JSON metadata includes names, source, attribution and licence. Keep it with distributed data.

Vertex records are sorted into cells by floor(latitude × 1000), then floor(longitude × 500). Coordinates use units of 0.00001 degrees. Each record starts with signed deltas in latitude and longitude from the preceding vertex, initially zero, then the unsigned arc count. Each arc stores the signed difference between target and source indices followed by unsigned flags. All record integers use unsigned base-128 varints with ZigZag for signed values. Bits 0 and 1 permit outgoing and incoming travel respectively. Bit 2 denotes steps. The remaining bits index the street name table. Every link has an arc at each endpoint. Split long segments so each coordinate delta stays within 45 units. Connect only shared OSM nodes.

The reference importer is `server/footpaths.py` in Rendezvous Kit. Run `node footpath-kit/test.mjs` and `node footpath-kit/conformance.mjs` from that repository root for compiler and cross-language checks. The MIT licence applies to code. Regional map data has its own licence.
