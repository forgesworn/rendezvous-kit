# @forgesworn/map-kit

Dependency-free ESM core extracted from Flock's offline area, bounding box and style work. See FLOCK-LICENSE. Install the supplied tarball with npm. The module has no network or storage side effects.

```js
import { areaBounds, clipBox, mapStyle, tileAt } from '@forgesworn/map-kit'
const boxes = clipBox(areaBounds([{lat:53.99,lon:-1.54}],2000))
const xyz = tileAt(53.99,-1.54,15) // [x, y]
const style = mapStyle('archive','night','https://example.org/fonts/{fontstack}/{range}.pbf')
```

For repeated route playback use `const at = prepareRoute(path)` and `at(0.5)` for the halfway point by distance. Supply latitude-first points with longitudes unwrapped across the date line. Preparation takes a snapshot and computes cumulative distances in O(n). Each seek uses binary search and clamps the fraction to [0, 1]. For a single point along a route, `routeAt(path, fraction)` remains available. `matchCities(rows, query)` preserves population order within exact names before returning prefix matches.

### Selecting tiles along a route

~~~js
import { routeTiles } from '@forgesworn/map-kit/corridor'

const path = [[51.51, -0.14], [51.5, -0.12]]
const tiles = routeTiles(path, 15, 1, 80)
~~~

Supply a non-empty latitude-first path with longitudes between −180 and +180, a zoom from 0 to 24, a margin (0 or 1, default 1) and a positive tile limit (default 256). The function walks each projected line through the XYZ grid, including cells between sparse points, and takes the shorter longitude arc across the date line. Exact corner crossings step diagonally. Margin 1 adds all neighbouring squares. Use margin 0 for a narrow trace.

The result is a list of unique `[x, y]` pairs sorted by column then row, independent of travel order. It returns `null` as soon as the limit is exceeded. You can then try a lower zoom. The module performs no network requests. Tile addresses can reveal the shape of a route if you send them to a server.

The Rust crate exposes `route_tiles(&path, 15, 1, 80)` with `&[[f64; 2]]` input and a `Result<Option<Vec<[u32; 2]>>, &'static str>` result. The Swift and Kotlin bindings are unchanged. Run `node map-kit/corridor.test.mjs` from the repository root with Cargo installed to compare the two implementations.

### Searching a local directory

```js
import { createNameIndex } from '@forgesworn/map-kit/names'

const places = [{ name: 'City Gallery', aliases: ['Art Hall'] }, { name: 'Town Hall' }]
const find = createNameIndex(places, place => place.name, place => place.aliases)
const matches = find('gal cit', { limit: 5 }).map(i => places[i])
const details = find.matches('art hall') // [{ index: 0, name: 'Art Hall', exact: true }]
```

Build once and keep the source rows unchanged. The function returns original row indices. It folds case, accents and punctuation, then matches word prefixes in any order. At least one prefix needs two characters. A name made entirely of initials also matches its complete sequence, such as `R.S.` and `R S`. Exact matches come first, then names starting with the whole query, then other matches. Within each class a lower `rank(row, index)` wins. Use a distance as the rank or return `Infinity` to exclude a row. Ties keep input order. The default limit is 6 and the maximum is 100.

The optional third argument supplies alternate names for each row. All words must match within one name. The index returns each row at most once. An exact alias beats a prefix. Within each text class a primary name beats an alias, then rank and input order decide. Use `find.matches` with the same options to show which spelling matched.

The index stores a folded string and one posting per distinct two-character word prefix in each name. It scans the smallest relevant posting list and keeps only the top results. For large directories, build and query it in a worker. This optional JavaScript module has no data, storage or network dependency. The Rust, Wasm, Swift and Kotlin projections are unchanged.

### Searching a street or house number file

~~~js
import { streetSearch } from '@forgesworn/map-kit/streets'

const streets = streetSearch(streetBytes)
const houses = streetSearch(houseBytes)
const roads = streets('Baker St', { rank: distanceInMetres, limit: 4 })
const points = houses('Baker Street', { number: '221B', rank: distanceInMetres })
~~~

Supply uncompressed RVS1 files as immutable Uint8Array values. Data is separate from the library. A rank function receives latitude and longitude in degrees. Smaller values win and non-finite values exclude a point. Without a rank, ties follow file order. Results contain name, lat, lon and an optional number. The default limit is 6 and the maximum is 100.

Search uses binary search on folded street names. It expands common road suffixes and prefers exact names. Prefixes of four or more characters work for streets. Number searches require the full street and one number of up to six digits with an optional letter. No interpolation is attempted.

The Rust module `streets` exposes `Index::new(&bytes)` and `row(i)` for allocation-free access to labels and point iterators. Both readers check row contents as they are used. Keep the input trusted. The JS search layer handles name folding and ranking. Use Rust or JavaScript to read street files.

RVS1 begins with the four ASCII magic bytes, a little-endian u32 row count and count + 1 absolute u32 offsets including the end of the file. Rows are ordered by `streetKey`. Each contains a one-byte UTF-8 byte length, the printed label and one or more points. Each point stores three unsigned base-128 varints, least significant group first. The first is zero for a street or 1 + 27 × house number + letter (0 for none, A through Z are 1 through 26). The other two encode zigzag latitude and longitude deltas in hundred-thousandths of a degree relative to the previous point, starting at zero for each row.

### Placing labels on a map

```js
import { lineLabel, labelBox, overlaps } from '@forgesworn/map-kit/labels'

const pin = labelBox(58, 45, 24, 32)
const street = lineLabel(-10, 40, 280, 100, 320, 200, 92, 20)
if (street && !overlaps(street, pin)) {
  // Draw centred at street.x, street.y with rotation street.angle.
}
```

Use screen units from the top left, with y increasing downwards and angles clockwise in radians. Pass two segment endpoints, the viewport width and height, then the measured text width and height including padding. `lineLabel` keeps the whole box in view and the text upright. It returns `null` if there is no room. `labelBox` takes a centre, positive dimensions and an optional angle. Touching edges are allowed. No renderer, font or map data is required.

Rust exposes `labels::line_label`. On mobile, `MapKit.labelFraction` (Kotlin) and `ForgeMapKit.labelFraction` (Swift) take the same eight arguments. Interpolate from the first endpoint to the second by the returned fraction. Skip a missing result. Use `LabelBox.overlaps` for rotated boxes. Invalid boxes return a missing result in the mobile bindings.

### Following a road shape

```js
import { prepareTrack } from '@forgesworn/map-kit'

const track = prepareTrack([[51.50, -0.12], [51.501, -0.122], [51.503, -0.121]])
const first = track.locate(51.5002, -0.1203)
const next = track.locate(51.501, -0.122, first.metres, 10)
console.log(next.point, next.remainingMetres, next.offsetMetres)
const ahead = track.pointAt(next.metres + 20)
```

Supply latitude-first vertices with longitudes in [−180, 180]. The track needs at least two distinct points. The index snapshots its input, sums segment lengths and groups segments in blocks of 32. `lengthMetres` gives total length. `distanceAt(i)` gives the cumulative distance up to the original vertex at index i. A fix returns a projected point, zero-based segment index, distance along the track, remaining distance and distance from the shape. Supplying a previous distance helps with near ties on loops or crossings. The initial match favours the earlier segment. Discard location history when tracking ends.

Use `track.pointAt(metres)` in JavaScript or `track.point_at(metres)` in Rust to sample the road at a distance from the start. Each lookup takes O(log n) time using the same cumulative distances as the matcher. It returns latitude and longitude, takes the shorter way across the date line and clamps finite distances to the endpoints. Non-finite distances throw in JavaScript and return `None` in Rust. These points describe the planned route. They do not measure which way a device is facing.

Optionally supply reported horizontal accuracy in metres after the previous distance. The matcher favours progress close to the last confirmed distance when several parts of the journey fit a noisy reading. The preference is bounded at 20 metres. Omit accuracy for the original 4 metre preference. For a distance to the nearest part of the route without any preference, omit both arguments.

Rust applications can build `forgesworn_map::track::Track::new(&path)` from a slice of `[latitude, longitude]` pairs. Call `track.locate([lat, lon], Some(previous_metres), accuracy)` with an accuracy of zero for the default preference. Use `None` for the initial fix. Both implementations build an index once. Rust performs no allocation per lookup. Neither retains the supplied locations. The Swift and Kotlin interfaces are unchanged.

Distances use a local equirectangular projection for short segments. Accuracy varies with the quality of the road shape and location fix. A position alone can be ambiguous at junctions, on parallel streets or where a route doubles back. Check position accuracy and offset before advancing guidance. The lookup skips distant blocks but can still scan all segments in the worst case.

The `projectFraction(lat, lon, aLat, aLon, bLat, bLon)` primitive returns the closest fraction from 0 to 1 on one street segment, including across the date line. A repeated point returns 0. It is available in JavaScript, via `createMapper` in Rust/Wasm, and through Swift and Kotlin bindings. Invalid coordinates throw in JavaScript and Kotlin and return nil in Swift. The multi-segment index is available in JavaScript and Rust.

Web Mercator tiles accept zoom 0–24, clip polar latitudes and put +180 in the last tile. Boxes are west, south, east, north. Split wrapped areas before extraction. Use createMapper(wasmBytes) for the Rust projection. The optional archive module accepts the caller's PMTiles and FileSource constructors, saves one local map in OPFS and supports removal. Register a PMTiles Protocol with MapLibre, add the returned archive and supply Noto Sans Regular glyphs. Web styles use OpenMapTiles, local styles use Protomaps vector data. Display the appropriate source credit.

For Android place the arm64 library in jniLibs/arm64-v8a and compile MapKit.kt. Keep the class dev.forgesworn.map.MapKit and its native method name when shrinking. For iOS link the arm64 static library, add its header and module map to Swift import paths and compile MapKit.swift. Use MapKit.tileAt or ForgeMapKit.tileAt with latitude, longitude and zoom. Return values are x and y. The native library supplies label placement, segment projection and tile addresses for a renderer such as MapLibre Native. Renderer, tile data and fonts are supplied by the application.

Run cargo test in rust, build with cargo build --release --target wasm32-unknown-unknown and copy target/wasm32-unknown-unknown/release/forgesworn_map.wasm to ../tiles.wasm. Run node test.mjs here and node scripts/map-conformance.mjs from the repository root. On a Mac with Xcode, Android NDK, Kotlin, JDK and the Rust targets, run sh scripts/map-mobile.sh from that root.
