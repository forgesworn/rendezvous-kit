# @forgesworn/map-kit

Dependency-free ESM core extracted from Flock's offline area, bounding box and style work. See FLOCK-LICENSE. Install the supplied tarball with npm. The module has no network or storage side effects.

```js
import { areaBounds, clipBox, mapStyle, tileAt } from '@forgesworn/map-kit'
const boxes = clipBox(areaBounds([{lat:53.99,lon:-1.54}],2000))
const xyz = tileAt(53.99,-1.54,15) // [x, y]
const style = mapStyle('archive','night','https://example.org/fonts/{fontstack}/{range}.pbf')
```

For repeated route playback use `const at = prepareRoute(path)` and `at(0.5)` for the halfway point by distance. Supply latitude-first points with longitudes unwrapped across the date line. Preparation takes a snapshot and computes cumulative distances in O(n). Each seek uses binary search and clamps the fraction to [0, 1]. For a single point along a route, `routeAt(path, fraction)` remains available. `matchCities(rows, query)` preserves population order within exact names before returning prefix matches.

The 0.2.0 changes are in the JavaScript library. The [0.1.0 native downloads](https://github.com/forgesworn/rendezvous-kit/releases/tag/map-kit-v0.1.0) still supply the matching projection for Swift and Kotlin.

Web Mercator tiles accept zoom 0–24, clip polar latitudes and put +180 in the last tile. Boxes are west, south, east, north. Split wrapped areas before extraction. Use createMapper(wasmBytes) for the Rust projection. The optional archive module accepts the caller's PMTiles and FileSource constructors, saves one local map in OPFS and supports removal. Register a PMTiles Protocol with MapLibre, add the returned archive and supply Noto Sans Regular glyphs. Web styles use OpenMapTiles, local styles use Protomaps vector data. Display the appropriate source credit.

For Android place the arm64 library in jniLibs/arm64-v8a and compile MapKit.kt. Keep the class dev.forgesworn.map.MapKit and its native method name when shrinking. For iOS link the arm64 static library, add its header and module map to Swift import paths and compile MapKit.swift. Use MapKit.tileAt or ForgeMapKit.tileAt with latitude, longitude and zoom. Return values are x and y. The native library supplies tile addresses for a renderer such as MapLibre Native. Renderer, tile data and fonts are supplied by the application.

Run cargo test in rust, build with cargo build --release --target wasm32-unknown-unknown and copy target/wasm32-unknown-unknown/release/forgesworn_map.wasm to ../tiles.wasm. Run node test.mjs here and node scripts/map-conformance.mjs from the repository root. On a Mac with Xcode, Android NDK, Kotlin, JDK and the Rust targets, run sh scripts/map-mobile.sh from that root.
