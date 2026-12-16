# Hosting the planner

A planner deployment keeps the application, map tiles, postcode packs, map extraction and routing on one HTTPS origin, the origin of a service you run. The planner contacts no service run by its makers. The [own-service bundle](./own) does this with a key on every data path, and its [guide](../navigation/docs/own-service.md) is the way to set one up. The notes below describe the data and the build steps, and the loopback layout that [`routes.caddy`](./routes.caddy) shows is the older, keyless one. No planning request requires an upstream map or geocoding service. Data imports are separate maintenance operations. Town search, examples, estimates, invitations and local archives still work without this server.

## Data

- Supply a local Valhalla graph and a matching service version on loopback port 18572. The deployed graph has UK coverage, including Belfast. Street tiles also cover the Republic of Ireland, where the current graph lacks local streets. Each point must match a routable edge within 500 metres. If the router cannot match it the planner falls back to labelled estimates. Test the actual coverage with representative walking, cycling and driving cases when replacing it. Enable only local tiles. Disable request logging and upstream tile downloads. Keep the graph read-only and cap resources on the router.
- Supply a Protomaps vector archive called `maps/islands.pmtiles`. The regional build uses the 11 December 2026 daily basemap, zooms 0 to 15 and the bounds in `map.json`. Run `go-pmtiles extract --bbox=-10.8,49.5,2.1,61.1 --maxzoom=15 INPUT.pmtiles OUTPUT.pmtiles`, then `go-pmtiles verify OUTPUT.pmtiles`. Install the verified replacement atomically and restart the tile reader. Keep map credits with the site. The [Protomaps guide](https://docs.protomaps.com/basemaps/downloads) describes available builds.
- Build the fixed venue directory as described below. It contains the same points for every browser.
- From the [GeoNames postal export](https://download.geonames.org/export/zip/) run `python3 server/postcodes.py GB_full.csv.zip postal`. Publish the area packs. The client sends only the one or two area letters to fetch a pack, then matches the full code on the device. Keep the GeoNames, Royal Mail and OpenStreetMap notices in `docs/credits.txt`.
- Publish the contents of `docs/` under `site/`. This is the same build as Pages, including its town index. Keep `server/`, build inputs, logs and the routing graph outside the public directory.

### Greater Manchester timetable

Install `server/manchester.py` and executable `server/update-timetable.sh` under `/opt/bulk/rendezvous/server`. Use Python 3.11 or later with Europe/London zone data and curl. Create `/opt/bulk/rendezvous/timetable` writable by deploy. The two rendezvous-timetable units belong in /etc/systemd/system. Run `systemctl daemon-reload`, start rendezvous-timetable.service once and check its result and the public file before enabling rendezvous-timetable.timer with `--now`.

At 03:15 UTC the job fetches one fixed [TfGM GTFS export](https://ckan.publishing.service.gov.uk/dataset/gm-public-transport-schedules-gtfs) independently of users. It checks publication time, service dates, counts and size before an atomic replacement. Check `journalctl -u rendezvous-timetable.service` for source hashes, mapped patterns and errors. Failed builds leave the previous file in place. Packs expire after 72 hours. Caddy serves only the two fixed timetable and walking network paths in that directory. Keep the attribution and ODbL download in [the data notice](../docs/data.html#timetable). The [pack format and search limits](../transit-kit/README.md) travel with the separate MIT library.

### Greater Manchester walking network

Use the same verified Geofabrik Great Britain PBF as the venue directory and pyosmium 4.3.0. The deployed source has SHA256 `bfb7e36de8d174d58f8c38f8bf6b484cff595ef2c41b71dba988a703ad0c9fd2`. Use an empty build directory for intermediate files.

```sh
python3 -B server/footpaths.py crop maps/great-britain.osm.pbf build/region.osm.pbf build/ways.osm.pbf
python3 -B server/footpaths.py build/region.osm.pbf build/ways.osm.pbf build/greater-manchester-walks-v1.bin.gz 'Geofabrik Great Britain 2026-12-12, Greater Manchester extract'
node footpath-kit/test.mjs
node footpath-kit/conformance.mjs
node transit-kit/footpaths.test.mjs
```

The network is independent of the daily timetable. Verify a rebuilt network against actual stop pairs, check its compressed size against the consent text and publish it atomically in `timetable/`. Keep the source date, visible attribution and ODbL download up to date. The [FPK1 format](../footpath-kit/README.md) includes both ends of each directed link. The importer splits at excluded or missing nodes. It omits private and conditional access without a public walking permission, area polygons, and steps or streets tagged against walking. An available path does not establish step-free or present-day access.

### Local venue and entrance directory

Run `npm ci` in the repository root. For entrances and squares, install osmium-tool and pyosmium on the build host (tested with 4.3.0). Store the [Great Britain](https://download.geofabrik.de/europe/great-britain.html) and [Ireland including Northern Ireland](https://download.geofabrik.de/europe/ireland-and-northern-ireland.html) OSM PBF extracts outside the site. Check the dated files against the published checksums. The examples below use local copies of the 2026-12-12 extracts. Keep the source dates, checksums and previous directory for rollback.

```sh
mkdir -p build
node scripts/build-venues.mjs maps/islands.pmtiles build/sources.json.gz --sources
python3 server/entrances.py build/sources.json.gz build/venues.json.gz \
  maps/great-britain.osm.pbf maps/ireland-and-northern-ireland.osm.pbf
for region in great-britain ireland-and-northern-ireland; do
  osmium tags-filter -o "build/$region.areas.osm.pbf" "maps/$region.osm.pbf" nw/place=square w/highway=pedestrian
done
python3 -B server/squares.py build/venues.json.gz build/squares.json.gz build/*.areas.osm.pbf
python3 -B server/landmarks.py build/squares.json.gz build/sources.json.gz build/landmarks.json.gz \
  maps/great-britain.osm.pbf maps/ireland-and-northern-ireland.osm.pbf
python3 -B server/venues_extra.py build/landmarks.json.gz docs/map/venues.json.gz \
  maps/great-britain.osm.pbf maps/ireland-and-northern-ireland.osm.pbf
node scripts/build-first-search.mjs
node scripts/offline.mjs
npm run check:map
```

The final venue pass adds named galleries, markets, stadiums, shopping centres, ferry terminals, town halls, cultural and event spaces and missing museums and attractions. It filters restricted and indoor features. A way or relation gets a pin on the middle segment of its longest complete outer way by node count. This is a reference point only. The pass prefers existing rows and skips additions with the same case-folded name within 150 m, which can merge distinct neighbours. Run it after landmark enrichment.

The first step extracts named points at maximum zoom, skips tile buffers and sorts by latitude. The intermediate file includes typed Protomaps source identifiers. Keep it private. Without `--sources` the script produces a four-column directory for deployments without entrance data.

The join checks the exact OpenStreetMap way or relation and its name. It uses only tagged nodes on that way, outer or outline members, or explicit entrance members. Unrelated nearby buildings and inner courtyards are excluded. It filters restricted tags and requires positive access or foot access for gates. It keeps up to eight distinct points within 1 km. Only a unique main entrance defaults to a new pin in Directions. The data cannot establish present-day access or suitability for a particular vehicle.

The squares step includes named squares and closed pedestrian areas, including markets without a named road through them. Keep the node references when filtering. A square can use a mapped node. A closed way uses the midpoint of a boundary segment. The filter excludes indoor spaces, buildings and restricted access tags. Check the actual public access before travelling. Rebuilding replaces only the square and pedestrian area categories.

The fifth column is optional and contains latitude, longitude (both in hundred-thousandths of a degree) and type for each entrance. The optional sixth column uses the overview’s signed delta format relative to the original pin, with longitude first. Complete outer segments of at most 512 vertices in total are retained for orientation. The web build needs no extra service or runtime package. Keep the ODbL notice and update the source dates in `docs/credits.txt` with each rebuild.

The landmarks step joins alternate spellings by object type, ID and mapped name. The optional seventh field holds up to eight names. The builder uses local OSM tags, including the article title in a language-tagged wikipedia field when it shares a word with the place. It never retrieves articles. The file also includes selected named artwork, monuments, castles, zoos, aquariums and theme parks. These use a node or a boundary segment as a reference point and do not imply public access. Rebuild search areas after any directory change.

### Local street and house number search

Use the same two original PBFs as the entrance build. From the repository root, with osmium-tool, pyosmium, GNU sort and Node installed, create a fresh build directory. Keep intermediate files outside the public tree.

~~~sh
mkdir build/streets
for f in build/osm/*.osm.pbf; do
  prefix=build/streets/$(basename "$f" .osm.pbf)
  osmium tags-filter -R -o "$prefix.raw.osm.pbf" "$f" \
    w/highway=primary,secondary,tertiary,unclassified,residential,pedestrian,living_street,road,service,trunk,footway,cycleway,track \
    n/addr:housenumber w/addr:housenumber
  python3 -B server/streets.py "$prefix.raw.osm.pbf" "$f" > "$prefix.tsv"
done
LC_ALL=C sort -u -S 850M --parallel=2 -T build/streets build/streets/*.tsv > build/streets/sorted.rows
node --max-old-space-size=2500 scripts/build-streets.mjs build/streets/sorted.rows build/streets
sha256sum build/streets/*.bin.gz
cp build/streets/streets.bin.gz docs/map/
node scripts/build-map.mjs
node scripts/build-first-search.mjs
node scripts/offline.mjs
~~~

After any change to the cities, venues or streets files, run `node scripts/build-first-search.mjs` before rebuilding the offline manifest. This uses Cargo and the Map Kit Rust reader to stream the road points. The browser and builder share the town radii in `docs/places.js`. The two smaller files contain central street points and landmark names, including other venues with the same folded name. `npm run check:map` rebuilds and compares their decompressed contents.

Road points use the midpoint of a middle segment on each named way with selected highway tags. The builder thins nearby points with the same name to roughly 400 m spacing. House points need both addr:street and a simple addr:housenumber. Ways use a segment midpoint, nodes their actual position. The data excludes units, ranges and interpolation. Treat locality labels as approximate. See the [Map Kit format](../map-kit/README.md#searching-a-street-or-house-number-file) and keep the ODbL notices current.

Publish `numbers.bin.gz` under `search/20261212/` beside `site/`. Check both SHA-256 digests and the printed point counts. Serve the gzip bytes unchanged without Content-Encoding. Use a new date for every update and keep the previous file for saved planners and rollback. Update the URLs in `docs/maps.js` and `docs/search-area.js`, tests, download sizes and `docs/credits.txt` before regenerating the offline manifest. The house file has separate consent and cache storage. Do not add it to the offline manifest. Validate the Caddy import before switching the deployment. Test both site origins. To roll back, restore the previous site and retain the versioned files.

### Optional search areas

Build these after the street, number, venue and city files are final. Use the same dated inputs throughout. Cargo runs the existing Map Kit reader. Allow about 1 GB of scratch space. The generator removes its temporary files.

~~~sh
node scripts/build-search-areas.mjs build/streets/numbers.bin.gz build/areas
cp build/areas/areas.js docs/map/
node scripts/offline.mjs
npm run check:map
~~~

Each number in `docs/map/areas.js` identifies a populated cell spanning 1° north and 2° east. The south-west corner of cell 10 is 49°N, 11°W. Number cells eastwards in rows of seven, moving north one degree per row. Include 0.24° latitude and 0.50° longitude on each side for a 25 km search around any point in the cell. Each gzip payload starts with ASCII RVA1 and three unsigned little-endian 32-bit integers giving the cell number, street byte length and number byte length. The two RVS1 indexes are followed by the venue JSON. The browser checks the compressed size and SHA-256 against the bundled catalogue before opening a file.

Deploy only `build/areas/*.bin.gz` to `search/20261214/areas/`. The unchanged national numbers file keeps its original URL. Keep the earlier catalogues in `docs/map/areas-20261212.js` and `docs/map/areas-20261213.js` for saved copies. The 20261214 edition still uses the 12 December source files. Validate the Caddy import and compare every hosted digest against the catalogue before switching the site. Never reuse a URL for changed bytes. Retain older versions for saved installations. Use the same rollback procedure as for the numbers file. An obsolete, incomplete or evicted regional cache falls back to the national search without requesting another region.

## Services

The example systemd units expect Node 22 or later and go-pmtiles. Configure the working directory, archive, public map URL and approved Pages origin for your host. Copy `map.json` next to `site/` and `postal/`, with its tiles address set to your own host (the own-service bundle writes it with `node evenway.mjs tiles`). Import `routes.caddy` inside the HTTPS site's route before any catch-all handler. Disable access logging for the site and upstream services. Validate Caddy before reloading it. Keep loopback ports 18570 to 18572 private. Configure the matching URLs in the planner and regenerate the offline manifest after edits.

The gateway favours land routes for walking, cycling and driving because the graph lacks ferry timetables. It applies the same preference to travel areas, matrices and directions. A ferry can still be returned where necessary.

For `auto` requests to `route` and `sources_to_targets`, the gateway also accepts an optional `avoid` array. It must contain one to three distinct entries from `tolls`, `motorways` and `ferries`. The gateway sets `use_tolls` to zero with a 3,600 second booth penalty or `use_highways` to zero as requested. Ferry preference is already zero. These are routing preferences. Caller-supplied cost settings are discarded. The planner checks the primary path and returned alternatives for clear summary flags and conflicting manoeuvres. Matrices cannot verify individual roads. When upgrading the graph or router, check a toll crossing, a motorway journey and a ferry-only connection with and without these options.

Deploy `lanes.mjs` and `tiles.mjs` beside `planner.mjs` and `limits.mjs`. On an `auto` route, `lanes: true` requests the same sanitised profile from the same loopback router a second time in OSRM format. The browser still makes one request for that drive. A unique polyline6 match and matching step boundaries are required for each path. The gateway adds `trip.legs[0].lane_guidance` with the geometry index, location and lane fields from the matched intersections. The adapter checks each position against the decoded geometry and validates the lane set before use. Native directions remain available if this optional pass fails.

The extra pass has a 1.5 second timeout, a 1 MiB native response limit and a 4 MiB OSRM response limit. It adds at most 512 KiB to the reply. The browser keeps up to 2,048 diagrams per drive with 2–12 lanes each. A missing diagram makes no assertion about the road ahead.

The gateway accepts small JSON requests for up to five travellers and 25 destinations. Each five destinations or part thereof costs one unit of the 80-unit minute budget. A directions request costs one unit plus one for each requested alternative, even if the router finds only one path. Only the route endpoint accepts `alternates` and its value must be 0, 1 or 2. Comparing all three modes with alternatives costs nine units plus up to three for the optional driving lane pass. The extra pass is skipped if its units are unavailable. The gateway rebuilds each request from validated fields. Isochrones accept 1–120 minutes. The local extractor reads only the regional archive and removes its temporary file. It accepts up to half a degree in each dimension. The in-memory per-IP budget expires after a minute and is swept every 30 seconds. No persistent sessions are required.

## Full route street maps

Install the gateway files together before deploying the site, then restart `rendezvous-road`. No change to the tile archive, readers or Caddy routes is required. Existing clients and compact maps use the individual tile URLs.

For a full map the browser calculates fixed zoom 15 addresses locally. After confirmation it posts JSON such as `{"tiles":[[16372,10901]]}` to `/api/tiles` relative to the planner service. Each request contains up to 128 distinct [x, y] pairs, sorted by map position within each leg. The gateway reads those addresses in order from the same loopback tile reader. Each response is a gzip-compressed sequence of big-endian records with two unsigned 16-bit tile coordinates, one unsigned 32-bit length and that many uncompressed vector tile bytes. A missing square fails the batch. There is no server-side journey file.

The gateway allows two active map batches and a separate allowance of 48 batches per IP per minute. One full map uses up to 16 sequential requests. The browser checks each address and length, requires every tile and enforces 2 MiB per tile and 24 MiB per map, including reused tiles. Oversized or incomplete downloads leave the previous map in place. Check a long drive with **Route map → Full route**, save it, disconnect and reopen. Confirm the street layer remains available between distant junctions.

## Traffic Wales and point avoidance

Install `traffic.py` in `server/` and create `traffic/` beside `site/`, writable by the service account. Use the system Python 3 interpreter. Install the two `rendezvous-traffic` units, reload systemd and enable the timer. The timer waits at least five minutes after each attempt. The [public feeds](https://traffic.wales/rss) are the only upstream requests. The job reads both English RSS feeds, keeps the titles, time windows and point coordinates and atomically replaces one JSON file. The earlier Last-Modified value sets its age. Empty feeds are allowed. Check `systemctl status rendezvous-traffic.service` after a failed update. A missing timestamp, unexpected format or failed fetch leaves the previous file intact. Clients drop it after 20 minutes.

Import the fixed path in `routes.caddy`, validate and reload Caddy. Verify the source, credit, age and coordinates in `traffic/wales-v1.json` from both planner origins. Serve this file with no-store. It is independent of the routing gateway and its rate limit. Keep the [publisher credit](https://traffic.wales/developers) and [licence](https://traffic.wales/copyright-statement) with the data. To retire, stop and disable the timer and withdraw that path.

## Scottish road works

`scotland.py` reads the [Scottish Road Works Register open data](https://roadworks.scot/publications/scottish-road-works-register-open-data) daily export under the Open Government Licence v3. It requests `https://downloads.srwr.scot/disruptions-export/api/v1/daily/` and follows only the publisher's redirect to its export file. No account or key is needed. Install the two `rendezvous-scotland` units, reload systemd and enable the timer. It runs twice a day because the register updates overnight. Each run downloads about 7 MB.

The job keeps only structured fields: reference, phase, traffic management, status, start, end, street, town, the location wording, the point and the works' geometry. Descriptions, promoters and bus details are dropped. Geometry is converted from British National Grid to WGS84 with an inverse Transverse Mercator on the Airy ellipsoid and a Helmert transform. Across the December 2026 export, converted centres were within 1.83 m of the register's own latitude and longitude, with a median of 0.71 m. Each report keeps at most 16 parts and 128 points, simplified by no more than 8 m. The register's centroid must convert to within 50 m of its own latitude and longitude, and every converted point must fall inside the bounds clients accept. Geometry that fails a check, lies more than 10 km from its centre point, has more than 16 parts or needs more simplification is left out, and that report matches by its point. If a snapshot would exceed 4 MB, geometry is dropped first from reports that never stray more than 45 m from their point, where the centre rule already matches as much, then from the largest. Location wording that looks like contact details is dropped too. Restrictions that leave the carriageway open, works that have ended, and works starting more than 30 hours later are left out. A phase listed as closed, cleared or cancelled never appears, even if the current file still lists it. When a phase appears twice, the latest update wins. Up to 5% of damaged rows are skipped. Beyond that, or with a stale or future export, unexpected files or columns, the previous snapshot stays in place. Clients drop a snapshot 30 hours after the export, so one missed day makes it stale. Each report also carries its own end time.

Import the fixed `/traffic/scotland-v1.json` path in `routes.caddy`. On an Apple M4 Max, the December 2026 export gave 4,404 reports in 2.0 MB, 4,401 of them with geometry, including all 771 closures, built in under 3 s with 52 MiB at peak. `node navigation/scripts/scotland-contract.mjs --live` runs the importer against the current export and checks that the navigation core accepts it. This is a daily register of planned and current road works. It does not cover incidents or congestion, which need the gated Traffic Scotland DATEX II service. To retire it, stop and disable the timer and withdraw the path.

For an `auto` route the optional `bypass` field accepts a single object with `lat` and `lon` values or an array of one to three distinct points. The gateway builds a 16-sided ring enclosing a 150 m radius around each centre. The planner checks every segment against all selected points before offering the first suitable route. The same rule applies to routes requested during guidance. Check the running Valhalla version supports `exclude_polygons` when upgrading. Only the client retains the centres. Each driving request for the selected leg includes its own points, subject to consent. Older installed clients still send a single object.

## Checks

Run `npm run check:map` for data, contract and geometry tests. With Playwright available, `node scripts/check-live.mjs` exercises postcode lookup and a Soho to Bloomsbury walking plan. Set `SITE_URL=https://forgesworn.github.io/rendezvous-kit/` to check cross-origin requests too. The gateway requests written instructions as well as geometry. Check that each traveller has real directions and that selecting a turn highlights the corresponding path. Confirm that only the application origin and the configured ForgeSworn host receive requests. Run `node scripts/inspect.mjs` with the same environment to exercise offline installation and deletion.

Run `node scripts/check-guidance.mjs --alternatives` separately to check all returned paths on six public landmark pairs. Set `SERVICE_URL` and `SERVICE_KEY` for your own service. This spends 54 units on its router. The replay stays on the device. It samples once per second, with one clean pass and ten deterministic passes each at 5 and 10 metres of simulated error. Compare the number of paths first, as graph updates can change the set. Look for unseen steps, repeated turn prompts and journeys without a confirmed road endpoint after five stationary samples. Use `node scripts/check-guidance.mjs --extended` for the same routes and 60 extra trials per error level with no extra requests. Both runs count a return to a previously announced step as a repeat. Normal distance reminders within a step do not count. These simulations cannot establish real arrival at a venue.

Run `node scripts/check-entrances.mjs` in a separate minute. It uses up to 54 routing units. On the same six landmark pairs, compare the original pins, the default selection and an explicit choice of the first listed entrance wherever available. Each row reports routes with any gap over 15 m, individual endpoints over that threshold, and mean and maximum straight-line gaps. Unchanged choices reuse the same response. A smaller gap only measures proximity to the requested point.

On the routing host, `node server/check-arrivals.mjs` checks more destinations using the loopback graph only. It selects the nearest 20 public and cultural venues with distinct single main entrances between 250 m and 25 km from each fixed origin, or all matches if fewer. Each comparison keeps the starting point fixed. The destination changes from the place pin to the entrance. The comparison counts only pairs with two usable routes and reports failures separately. Improved and worse count crossings of the 15 m threshold. Results describe places with a mapped main entrance. The test runs one request at a time with a 250 ms pause.

Run `node server/check-arrivals.mjs docs/map/venues.json.gz --walks` on the same host to check final walks for cycling and driving. Use `--first-walks` instead to reverse the same sample and check walks from entrances to the road. For each gap over 15 m, the script requests one walking route, verifies a match within 15 m at both ends, excludes ferries and checks arrival after serialising and restoring the journey. Counts describe the local graph and this sample only. Parking and physical access need separate checks.

When updating the map or graph, retain the previous verified copy until the browser check passes. Keep the existing local-only planner usable during maintenance.

## Measuring name retrieval

Run `node scripts/measure-names.mjs` offline. It searches once for each alternate name in the full directory using a 25 km radius around the source point rounded to 0.1° on both axes. The first and top six counts require the original row, even for names shared by different places. The exact label count only checks the folded spelling. These results describe retrieval from the current data. They cannot measure how many places are missing or how people search. Timings include ranking in Node and exclude downloads, unpacking and browser rendering.

## Own service bundle

`own/` packages the gateway, limits and importers above for a private person's own service: Docker Compose first, a systemd script as the fallback, one key enforced by Caddy on every path. See `own/compose.yaml` and the guide at `navigation/docs/own-service.md`. Test it with `npm run check:own-service`.
