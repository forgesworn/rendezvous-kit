# @forgesworn/map-kit

Dependency-free ESM core extracted from Flock's offline area, bounding box and style work. See FLOCK-LICENSE. Install the supplied tarball with npm. The module has no network or storage side effects.

```js
import { areaBounds, clipBox, mapStyle, tileAt } from '@forgesworn/map-kit'
const boxes = clipBox(areaBounds([{lat:53.99,lon:-1.54}],2000))
const xyz = tileAt(53.99,-1.54,15) // [x, y]
const style = mapStyle('archive','night','https://example.org/fonts/{fontstack}/{range}.pbf')
```

For repeated route playback use `const at = prepareRoute(path)` and `at(0.5)` for the halfway point by distance. Supply latitude-first points with longitudes unwrapped across the date line. Preparation takes a snapshot and computes cumulative distances in O(n). Each seek uses binary search and clamps the fraction to [0, 1]. For a single point along a route, `routeAt(path, fraction)` remains available. `matchCities(rows, query)` preserves population order within exact names before returning prefix matches.

### Searching a local directory

```js
import { createNameIndex } from '@forgesworn/map-kit/names'

const places = [{ name: 'City Gallery' }, { name: 'Town Hall' }]
const find = createNameIndex(places, place => place.name)
const matches = find('gal cit', { limit: 5 }).map(i => places[i])
```

Build once and keep the source rows unchanged. The function returns original row indices. It folds case, accents and punctuation, then matches word prefixes in any order. At least one prefix needs two characters. Exact matches come first, then names starting with the whole query, then other matches. Within each class a lower `rank(row, index)` wins. Use a distance as the rank or return `Infinity` to exclude a row. Ties keep input order. The default limit is 6 and the maximum is 100.

The index stores a folded string and one posting per distinct two-character word prefix in each name. It scans the smallest relevant posting list and keeps only the top results. For large directories, build and query it in a worker. This optional JavaScript module has no data, storage or network dependency. The Rust, Wasm, Swift and Kotlin projections are unchanged.

### Following a road shape

```js
import { prepareTrack } from '@forgesworn/map-kit'

const track = prepareTrack([[51.50, -0.12], [51.501, -0.122], [51.503, -0.121]])
const first = track.locate(51.5002, -0.1203)
const next = track.locate(51.501, -0.122, first.metres)
console.log(next.point, next.remainingMetres, next.offsetMetres)
```

Supply latitude-first vertices with longitudes in [−180, 180]. The track needs at least two distinct points. The index snapshots its input, sums segment lengths and groups segments in blocks of 32. `lengthMetres` gives total length. `distanceAt(i)` gives the cumulative distance up to the original vertex at index i. A fix returns a projected point, zero-based segment index, distance along the track, remaining distance and distance from the shape. Supplying a previous distance helps with near ties on loops or crossings. The initial match favours the earlier segment. Discard location history when tracking ends.

Distances use a local equirectangular projection for short segments. Accuracy varies with the quality of the road shape and location fix. A position alone can be ambiguous at junctions, on parallel streets or where a route doubles back. Check position accuracy and offset before advancing guidance. The lookup skips distant blocks but can still scan all segments in the worst case.

The `projectFraction(lat, lon, aLat, aLon, bLat, bLon)` primitive returns the closest fraction from 0 to 1 on one street segment, including across the date line. A repeated point returns 0. It is available in JavaScript, via `createMapper` in Rust/Wasm, and through Swift and Kotlin bindings. Invalid coordinates throw in JavaScript and Kotlin and return nil in Swift. The multi-segment index is JavaScript only.

Web Mercator tiles accept zoom 0–24, clip polar latitudes and put +180 in the last tile. Boxes are west, south, east, north. Split wrapped areas before extraction. Use createMapper(wasmBytes) for the Rust projection. The optional archive module accepts the caller's PMTiles and FileSource constructors, saves one local map in OPFS and supports removal. Register a PMTiles Protocol with MapLibre, add the returned archive and supply Noto Sans Regular glyphs. Web styles use OpenMapTiles, local styles use Protomaps vector data. Display the appropriate source credit.

For Android place the arm64 library in jniLibs/arm64-v8a and compile MapKit.kt. Keep the class dev.forgesworn.map.MapKit and its native method name when shrinking. For iOS link the arm64 static library, add its header and module map to Swift import paths and compile MapKit.swift. Use MapKit.tileAt or ForgeMapKit.tileAt with latitude, longitude and zoom. Return values are x and y. The native library supplies segment projection and tile addresses for a renderer such as MapLibre Native. Renderer, tile data and fonts are supplied by the application.

Run cargo test in rust, build with cargo build --release --target wasm32-unknown-unknown and copy target/wasm32-unknown-unknown/release/forgesworn_map.wasm to ../tiles.wasm. Run node test.mjs here and node scripts/map-conformance.mjs from the repository root. On a Mac with Xcode, Android NDK, Kotlin, JDK and the Rust targets, run sh scripts/map-mobile.sh from that root.
