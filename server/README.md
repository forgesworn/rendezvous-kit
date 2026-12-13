# Hosting the planner

The first-party deployment keeps the application, map tiles, postcode packs, map extraction and routing on one HTTPS origin. No planning request requires an upstream map or geocoding service. Data imports are separate maintenance operations. Town search, examples, estimates, invitations and local archives still work without this server.

## Data

- Supply a local Valhalla graph and a matching service version on loopback port 18572. The deployed graph has UK coverage, including Belfast. Street tiles also cover the Republic of Ireland, where the current graph lacks local streets. Each point must match a routable edge within 500 metres. If the router cannot match it the planner falls back to labelled estimates. Test the actual coverage with representative walking, cycling and driving cases when replacing it. Enable only local tiles. Disable request logging and upstream tile downloads. Keep the graph read-only and cap resources on the router.
- Supply a Protomaps vector archive called `maps/islands.pmtiles`. The regional build uses the 11 December 2026 daily basemap, zooms 0 to 15 and the bounds in `map.json`. Run `go-pmtiles extract --bbox=-10.8,49.5,2.1,61.1 --maxzoom=15 INPUT.pmtiles OUTPUT.pmtiles`, then `go-pmtiles verify OUTPUT.pmtiles`. Install the verified replacement atomically and restart the tile reader. Keep map credits with the site. The [Protomaps guide](https://docs.protomaps.com/basemaps/downloads) describes available builds.
- Build the location-independent venue file with `node scripts/build-venues.mjs maps/islands.pmtiles docs/map/venues.json.gz` from the repository root after `npm ci`. It extracts named points at the highest zoom, skips tile buffers and sorts by latitude. Keep the ODbL notice and update the source date in `docs/credits.txt`. Run `node scripts/offline.mjs` after changing any map asset.
- From the [GeoNames postal export](https://download.geonames.org/export/zip/) run `python3 server/postcodes.py GB_full.csv.zip postal`. Publish the area packs. The client sends only the one or two area letters to fetch a pack, then matches the full code on the device. Keep the GeoNames, Royal Mail and OpenStreetMap notices in `docs/credits.txt`.
- Publish the contents of `docs/` under `site/`. This is the same build as Pages, including its town index. Keep `server/`, build inputs, logs and the routing graph outside the public directory.

## Services

The example systemd units expect Node 22 or later and go-pmtiles. Configure the working directory, archive, public map URL and approved Pages origin for your host. Copy `map.json` next to `site/` and `postal/`. Import `routes.caddy` inside the HTTPS site's route before any catch-all handler. Disable access logging for the site and upstream services. Validate Caddy before reloading it. Keep loopback ports 18570 to 18572 private. Configure the matching URLs in the planner and regenerate the offline manifest after edits.

The gateway favours land routes for walking, cycling and driving because the graph lacks ferry timetables. It applies the same preference to travel areas, matrices and directions. A ferry can still be returned where necessary.

The gateway accepts small JSON requests for up to five travellers and 25 destinations. Each five destinations or part thereof costs one unit of the 80-unit minute budget. A directions request costs one unit plus one for each requested alternative, even if the router finds only one path. Only the route endpoint accepts `alternates` and its value must be 0, 1 or 2. Comparing all three modes with alternatives costs nine units. The gateway rebuilds each request from validated fields. Isochrones accept 1–120 minutes. The local extractor reads only the regional archive and removes its temporary file. It accepts up to half a degree in each dimension. The in-memory per-IP budget expires after a minute and is swept every 30 seconds. No persistent sessions are required.

## Checks

Run `npm run check:map` for data, contract and geometry tests. With Playwright available, `node scripts/check-live.mjs` exercises postcode lookup and a Soho to Bloomsbury walking plan. Set `SITE_URL=https://forgesworn.github.io/rendezvous-kit/` to check cross-origin requests too. The gateway requests written instructions as well as geometry. Check that each traveller has real directions and that selecting a turn highlights the corresponding path. Confirm that only the application origin and the configured ForgeSworn host receive requests. Run `node scripts/inspect.mjs` with the same environment to exercise offline installation and deletion.

Run `node scripts/check-guidance.mjs --alternatives` separately to check all returned paths on six public landmark pairs. This spends 54 units on the ForgeSworn router. The replay stays on the device. It samples once per second, with one clean pass and ten deterministic passes each at 5 and 10 metres of simulated error. Compare the number of paths first, as graph updates can change the set. Look for unseen steps, repeated turn prompts and journeys without a confirmed road endpoint after five stationary samples. These simulations cannot establish real arrival at a venue.

When updating the map or graph, retain the previous verified copy until the browser check passes. Keep the existing local-only planner usable during maintenance.
