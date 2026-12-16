# Navigation app

A free, UK-first navigation app that does not track its users. No account, advertising, analytics or location harvesting, and no requirement to contribute data. It is built on Rendezvous Kit and Map Kit and lives beside them in this repository, with its own build, tests and release checks. The product name is not chosen yet; "Navigate" is a placeholder.

## What works today

- Search towns, landmarks and town-centre streets from lists stored in the app, UK postcodes (only the area letters leave the device) and typed coordinates. A landmark with one tagged main entrance routes to that entrance.
- Choose a start or destination on the map: the land outline and town names stored in the app, drawn on the device, so moving the map sends nothing. The pin can be placed once the view is a few kilometres across, and the point is named by its coordinates, as the planner names a map pin.
- After a prompt, download the planner's full venue and street lists (two shared files, 16 MB) and search them on the device. They are held in memory for the visit and never saved.
- Choose a start by search, on the map or, after a prompt, from the device location.
- Compare up to three real road routes: time and distance, the difference from the fastest, main roads, tolls, motorways, ferries and a short reason to choose each. Driving options avoid tolls, motorways or ferries. When a start or destination is off the road network, each route says about how far from that pin it starts or ends.
- Optionally check official reports. One consent downloads two shared files: current Traffic Wales reports and the daily Scottish Road Works Register snapshot. Welsh reports within 500 m of each drive are listed with their source, age, credit and dates, and so are Scottish works whose own line or outline comes within 30 m. Scottish works without geometry are matched by their centre point within 75 m. Each report is pinned on the map where it meets the drive, not at the middle of long works. In the December 2026 export, all 771 closures carried geometry. A drive that crosses a closed road at a junction or on a bridge is matched as well, because direction and level are not known. Planned works are labelled as planned, even after their scheduled start, until the register reports them started. Each source reports on its own area only. A route wholly in that area can be told "No reports nearby". A route partly in it is told which part was checked, for example "No reports nearby in Scotland (rest of route not covered)". A route outside every area gets no traffic label. Each source is judged on its own: Welsh reports expire after 20 minutes, a Scottish snapshot after 30 hours, and each Scottish entry when its works end, without another download. One source failing or going stale never hides the other. Reports are advisory and never change a route or a time.
- Follow a route with turn, roundabout and distance prompts, the next turn when two are close together, remaining distance and arrival time. On a drive, where the routing service supplies lane markings, the junction ahead shows its lanes left to right with the ones to use picked out, in words for screen readers too. A lane diagram stays up only while positions keep coming, and is never spoken. Off-route detection explains which way to rejoin. A new route from the current position is a separate choice. Location stops on arrival or Stop.
- Speak prompts only with an on-device voice. Remote voices are never used; without a local voice the prompts stay on screen.
- Save one route, or one trip with stops, for offline use. After a cold restart without a connection the app opens, the saved route guides, and the app explains that a new route needs a connection.
- On Android and iOS, debug builds cover search, route comparison, guidance, new routes, one saved route and traffic reports with the same consent rules. They have no street map tiles. See [native/README.md](native/README.md).

Not yet: street map tiles, naming a chosen point after the street or place near it, keeping the full lists on the device between visits, incidents outside Wales, English and Northern Irish reports, traffic-adjusted times, background guidance with the screen locked, and the meet-up planner inside the app. See the repository's main README for the group planner.

## Privacy contract

These are tested in `scripts/e2e.mjs` against a mocked service:

| Promise | Check |
|---|---|
| Nothing is requested from the service on load | Request count after load |
| Each kind of request is explained first; refusing sends nothing | Postcode, route, traffic and reroute refusals |
| Only the postcode area is sent; the full code is matched on the device | Request URL and body scan |
| Route requests carry only latitude and longitude, with no referrer or cookie | Request body keys and headers |
| Comparing loaded routes and following one send nothing | Request counts while selecting, following and leaving the route |
| Location starts only when guidance starts, and stops on arrival, Stop or a denied permission | Stubbed `watchPosition` and `clearWatch` calls |
| A trip with stops has its own consent, asked every time; it never covers a two-point route and a two-point consent never covers it | Consent titles in both orders |
| A trip sends one request for each leg, one at a time, each with only its leg's two points and nothing linking them | Request log: count, order, bodies, headers, concurrency |
| A failed or cancelled trip says how many requests were sent, and Cancel stops the rest | Status text and request log after the pending answer arrives |
| Saving a trip stores nothing until its own consent is accepted, and then only the chosen routes, stays and names; no position or progress. It shares the one saved slot with a single route and replaces it only after saying so | Consent text, the stored record's keys, and the slot after refusing and after saving |
| Checking traffic on a trip is one check for the whole trip: the two shared files, once, asked about once a visit, and no request for any leg; a report never changes a time, a total or a chosen option | Consent, request log and the trip's figures before and after |
| A saved trip opens, totals and guides with the service unreachable, and deleting it asks first | Request log with the host unreachable; the slot after delete |
| Location is off at every stop and starts again only on Next | `watchPosition` and `clearWatch` counts |
| Any request outside the service paths fails the test | Request allowlist |

CI runs the check in Chromium. Firefox and WebKit pass when run locally with `NAV_BROWSER`. Playwright's WebKit offline mode bypasses the service worker, so in WebKit the cold restart runs with the host unreachable rather than the browser offline. None of this replaces a test on a physical phone.

Loading the app, a postcode pack or the traffic files reveals your IP address to the host. A route request reveals its start and destination, and repeated rerouting can reveal movement. The app says so before each one. It does not claim anonymity, and calculating a new route needs a connection.

## Architecture

| Part | Language | Responsibility |
|---|---|---|
| `core/` | Rust, no third-party crates | Route requests and decoding, route comparison, saved journey validation, turn-by-turn guidance, Welsh and Scottish traffic checks and matching, town, landmark, street and postcode search. No I/O and no clock: hosts pass bytes, positions and times. |
| C ABI (`core/src/ffi.rs`) | Rust | One interface for every host: JSON byte slices in, owned JSON buffers out. |
| `web/` | HTML, CSS and plain JavaScript | The web host: screen, consent dialogs, fetch, geolocation, local speech, Cache Storage and the offline service worker. It makes no routing or guidance decisions. |
| `native/` | C, Kotlin and Swift | The C header, a JNI bridge with a Kotlin binding, and a Swift package: the same core for Android and Apple hosts. They replay the core's recorded calls and agree with the WebAssembly build. See [native/README.md](native/README.md). |
| `native/android/` | Kotlin, platform APIs only | The Android host: search, route comparison and guidance. |
| `native/ios/` | Swift, UIKit | The iOS host: the same screens over the Swift package. |

Guidance follows a route with Map Kit's Rust track matcher. The core is a port of the planner's JavaScript (`journeyFor`, `prepareGuide`, `GuidanceCues`, `spokenTurn`, the lane diagrams of `decodeLanes` and `docs/lanes.js`, the first and final walks of `docs/approach.js` with the checks a new route for one stage must pass in `docs/recovery.js`, trips with up to four stops (the totals and leg times of `docs/stops.js` and the saved-trip checks of `openItinerary` in `docs/journey.js` and the arrival board's reckoning of a saved trip in `docs/arrival.js`, each leg still planned with its own request), the Traffic Wales checks, town search and the local street and landmark search, with the bundled or the full lists), which remains the oracle: `scripts/conformance.mjs` replays the same journeys, thousands of noisy fixes, traffic snapshots and searches through both and requires them to agree. Scottish reports have no planner counterpart yet; the core's unit tests and the journey check cover them.

## Commands

Run from the repository root.

```sh
cargo test --manifest-path navigation/core/Cargo.toml --locked   # core unit tests
node navigation/scripts/build.mjs --wasm                         # rebuild web/core.wasm (needs the wasm32-unknown-unknown target)
node navigation/scripts/conformance.mjs                          # core.wasm against the planner's JavaScript
node navigation/scripts/mutate.mjs                               # damaged and hostile input must never trap the core
node navigation/scripts/native.mjs                               # C, JVM, Swift, Android and iOS bindings (see native/README.md)
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node navigation/scripts/e2e.mjs   # NAV_BROWSER=firefox or webkit for the other engines
node navigation/scripts/serve.mjs                                 # http://127.0.0.1:8080/ with service paths disabled
node navigation/scripts/serve.mjs --live                          # forward /rendezvous/ to your own service (see below)
node navigation/scripts/build.mjs                                 # assemble navigation/dist for hosting
```

`serve.mjs --live` forwards your requests through the local server to your own service, named by `--service URL` or by `navigation/local/service.json`. That service sees your IP address and the points you send. The browser's own key goes with each request, so pair the browser with the service first.

The file `navigation/local/service.json` is untracked (`{ "address": "https://nav.example.org/rendezvous/", "key": "..." }`). Test builds read it once: `node navigation/scripts/android-app.mjs` or `ios-app.mjs` with the file present, or with `--service URL` and the key from the file, seeds that service on the first launch. With neither, the build is public and carries no service: the person connects one inside the app. Public and test builds speak HTTPS only; plain http to 127.0.0.1 or localhost is allowed in the check build alone, for the harnesses. `ios-app.mjs --release` builds the Release configuration, which cannot read a seed at all, and refuses to run while `--service` is given or the file exists.

## Self-hosting

The app has no default service. A person pairs it with their own, from a pairing link or an address and a key, and every request carries that key as `Authorization: Bearer <key>`. The app expects a service with these paths under its base, all behind the key: `info.json`, `api/route` (a Valhalla gateway such as `server/planner.mjs`), `traffic/wales-v1.json`, `traffic/scotland-v1.json` (from `server/scotland.py`) and `postal/<AREA>.json.gz`. Set the base in `web/index.html`:

```html
<meta name="navigation-service" content="/rendezvous/" />
```

Serve the app and the service from the same origin, or add the service origin to `connect-src` in the page's Content Security Policy. See [server/README.md](../server/README.md) for the router, feeds and data. Keep the credits in the app's "Privacy and data" section with any redistribution.
