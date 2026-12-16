# Run your own Evenway service

Evenway finds routes through a small service that you run yourself, or that someone you trust runs for you. Whoever runs that machine, and the company hosting it if you rent one, can see where you are going; the app's makers cannot, because they run nothing in the path. This guide sets one up with Docker Compose on a home server or a rented server, reached over HTTPS and paired with your phone by a link. The same service also runs the route planner, in a browser.

You need to be comfortable with a terminal and with pointing a domain name at a machine. Allow an afternoon the first time, most of it waiting for the map to build.

## 1. What you are setting up

A small service that calculates your routes and serves postcodes, place lists and traffic files. It covers Great Britain and Northern Ireland. It also serves the route planner (the web page for finding a fair place for a group to meet) at `/planner/`, and, if you choose them, map tiles for the planner and the Greater Manchester bus and tram timetable.

Whoever runs the machine, and its hosting company if you rent one, can see the start and end of the routes asked for, the places, postcode areas and map areas the planner asks for, the IP address and the time, and may keep them. The app and the planner contact no service run by their makers and send nothing to them. If you run the service for others, tell them this (section 8 says what else you owe them).

The service has one secret, a key. The apps send it with every request to your service and to nowhere else.

The service also serves the Evenway web app at its address, so the pairing link can open a page, and the route planner under `/planner/`. Those pages, and only their own fixed files (pages, scripts, styles, fonts and the place data that ship with them), are public: they show only that this host runs the app, never anyone's routes. The public files include place lists made from OpenStreetMap data, so anyone who finds the address can download them; section 9 covers the notices that go with that. Everything else needs the key: routes, isochrones, matrices, postcodes, place lists, search packs, timetables, map tiles, traffic files and the information file. Anything else, including a guessed address, is refused.

## 2. Choose where it runs

Pick one.

- A home server, or a Raspberry Pi 5 with 8 GB of memory and its disk on an SSD.
- A rented server with 2 to 4 GB of memory and 20 GB or more of disk.

Building the map needs about 16 GB of memory and 40 GB of free disk. If your service is smaller than that, build the map on a desktop and import it (section 4). Every option costs money. This guide names no company and recommends none: the choice, and who you trust with the machine, is yours.

## 3. Make it reachable over HTTPS

The apps connect only over HTTPS with a certificate from a public authority. They never accept plain http, a certificate they do not trust, or a redirect. Your phone must reach the service on mobile data, away from home.

Pick one way.

1. A domain name that points at the machine. This is the simplest way. Ports 80 and 443 must reach the machine, from your router if it is at home. The bundled web server (Caddy) then gets and renews a free certificate by itself.
2. Your own certificate files. Put them in `data/tls/` and add a file there called `own.caddy` containing one line, `tls /etc/caddy/tls/fullchain.pem /etc/caddy/tls/privkey.pem`, with those two files beside it.
3. WireGuard to a machine at home, with a domain name and a DNS challenge. The stock web server cannot answer a DNS challenge. Replace the `image:` line of the `caddy` service in `compose.yaml` with a Caddy build that includes your DNS provider's module, and put the challenge settings in a file in `data/tls/`. Let's Encrypt cannot reach a private address, so the domain name must be real even though the address behind it is not.

A certificate for a bare IP address is possible with some authorities, but Caddy does not ask for one by default and setup here does not accept an address of numbers. Use a domain name.

Company-run tunnels are not used. They put a third party's network between your phone and your service, which defeats the point.

## 4. Install

Install Docker with its Compose plugin, and Node 22 or later (used only for the setup commands). Then get the bundle:

```
git clone --depth 1 https://github.com/forgesworn/rendezvous-kit
cd rendezvous-kit/server/own
node evenway.mjs setup
```

Setup asks for:

- The domain name, such as `nav.example.org`.
- A name for the service, shown in the app (up to 40 characters).
- The features. Routing, with lane guidance and walking, is always on. Choose by yes or no: postcode lookup, the full place lists, Welsh traffic reports, and Scottish road works.
- Whether to include map tiles and the Greater Manchester timetable for the planner (both off by default). Map tiles need a Protomaps archive that you supply (below). The timetable is fetched daily from Transport for Greater Manchester.
- Whether to build the map here or import one built elsewhere. Setup shows this machine's memory and disk and recommends one.

It then copies in the web app (building it from the checkout if needed) and the planner, makes your key, writes it to `.env` (readable only by you) and prints the pairing link and the planner's address. After updating the bundle, refresh them with `node evenway.mjs web` and `node evenway.mjs planner`.

Build or import the map:

```
sh build-graph.sh build            # on the service, or on a desktop
sh build-graph.sh import /path/to/graph    # on the service, with the data/graph folder of a map built elsewhere
```

The build downloads the United Kingdom extract from Geofabrik (about 2 GB), checks its published checksum, builds the tiles with the pinned Valhalla version, and runs a check before switching: the graph must drive on the left, honour motorway avoidance and honour an exclusion ring. If a check fails nothing is switched. After a build on a desktop, copy the whole `data/graph` folder to the service.

The full place lists were copied during setup if you chose them. For postcodes, run `node evenway.mjs postcodes`, which downloads the GeoNames file once.

For the planner's map tiles (if you chose them), get a Protomaps basemap build from [Protomaps' downloads page](https://docs.protomaps.com/basemaps/downloads) (a one-off download that you make), cut it to the islands and check it with the `go-pmtiles` tool, then give it to setup:

```
go-pmtiles extract --bbox=-10.8,49.5,2.1,61.1 --maxzoom=15 INPUT.pmtiles islands.pmtiles
go-pmtiles verify islands.pmtiles
node evenway.mjs tiles islands.pmtiles
```

The same tiles draw the street map in the apps. The service tells the apps about them in `info.json` under `features.tiles`: the schema (`protomaps-v4`), the highest zoom (15), the bounds of the islands, the most squares one batch may ask for (128) and the mean size of a square at zoom 10, 12, 14 and 15, which default to typical figures for a cut of the islands, and you may measure your own file and put them in `data/stamps/tiles.json` as `mean`. The apps draw the street map only when this is present and the person has agreed for your service. They ask for squares as the person looks at a route, and once along the route when guidance starts, through `POST api/tiles` with a zoom from 10 to 15.

The bundle does not build the planner's house number and search area packs or the Greater Manchester walking network: they come from OpenStreetMap extracts by the steps in `server/README.md`. If you have built them, copy them in with `node evenway.mjs packs DIR`, where `DIR` holds `search/<date>/numbers.bin.gz`, `search/<date>/areas/NN.bin.gz` and `timetable/greater-manchester-walks-v1.bin.gz`. The planner offers only what the service says it has. Downloading a map area for offline use (the planner's `extract` request) is not offered by the Compose bundle.

Then start everything:

```
docker compose up -d
```

Caddy gets the certificate on first start. This needs the domain name to point at the machine and ports 80 and 443 to be open.

## 5. Pair your devices

Setup printed a pairing link. Print it again at any time with:

```
node evenway.mjs pair
```

If a QR code appears, scan it with the phone's camera and choose "Open in the app". Check that the address the app shows is your own before you choose Connect. Without a camera, copy the link to the phone and use Paste pairing link in the app's Your service screen.

The link holds the key after the `#`, a part that browsers and servers never send. Treat it like a password and send it only in a private message. To add another device, run the pair command again and open the same link there.

Then open Your service in the app. It lists what your service offers and hides what it does not.

To use the planner, open `https://nav.example.org/planner/` (with your own domain), which setup also prints as a link, and choose Your service: paste the pairing link, or type the address and key. The planner always runs on the service that served it. A link or address for another host is refused, so a copy of the planner on a static host such as GitHub Pages cannot be pointed at your service, and that copy contacts no service at all. The planner asks before connecting, shows the key only by its last four characters and sends it in a header on every request to your service, never in an address.

## 6. Keep it running

- Map. Rebuild monthly with `sh build-graph.sh build`. The new map is checked, then switched in; the old one stays beside it as `data/graph-previous-...` for you to remove when you are happy.
- Feeds. Postcodes and the place lists change rarely; refresh postcodes with the command above. Welsh and Scottish reports and the timetable (if chosen) refresh themselves. The planner treats a timetable older than 72 hours as expired, and the service then stops offering it.
- Upgrades. Update the bundle with `git pull`, run `node evenway.mjs sync-versions`, rebuild the map with `sh build-graph.sh build` (the map must always be built with the same Valhalla version the service runs), then `docker compose up -d`.
- Backups. Back up `.env`, which holds the key. Do not back up the map; it can be rebuilt.
- Without Docker. The same service runs under systemd with `server/own/systemd/install.sh`, using a Valhalla you install yourself and `systemd/build-graph-native.sh`. It is the fallback, with more steps to go wrong.

## 7. Lost a phone? Change the key

```
node evenway.mjs rotate-key
```

This makes a new key, restarts the web server and prints a new link. Every device, yours and anyone else's, then shows "did not accept this key" until it is paired again with the new link.

## 8. What you owe as operator

This is a plain summary, not legal advice. It does not replace reading the publishers' terms and the Information Commissioner's guidance.

### Who sees what

- You, as the person running the machine, can see every request that reaches it, if anything records it.
- The hosting company, if you rent the machine, can see the traffic and the machine's disk, whatever you do on it.
- Your network provider and the people between a phone and your server see that a connection is made, and its size and timing.
- The host name becomes public. A certificate authority publishes each certificate it issues in public Certificate Transparency logs, so anyone can see that your host name exists and when its certificate was issued. The app and planner pages at that address are public too, so anyone who finds it can see that it runs them. They cannot see anyone's routes.

### Data protection, by audience

- Just you, or your household or friends as part of private life: data protection law does not apply to purely personal or household activity. Tell the people you share it with what the service can see.
- Anyone else, such as a club, a workplace, a project or the public, or any service you offer or advertise: you are probably a controller of the IP addresses, route points and times that reach it. That can mean a privacy notice, a way for people to complain, a plan for reporting a breach within 72 hours, the data protection fee, a check of your hosting contract, and a check of any overseas access to the machine. Start with the Information Commissioner's Office: <https://ico.org.uk/for-organisations/>.
- A service that other people use to send messages or content to each other is a different matter and is not what this bundle is for.

### What Caddy logs, and for how long

The bundle sets no access log, so Caddy does not record each request. It does write its own start-up, certificate and error messages, and Docker keeps what a container prints. `compose.yaml` limits Caddy's to three files of 1 MB, so older lines drop out as new ones arrive, and recreating the container (`docker compose up -d --force-recreate caddy`) clears them. Error messages can include the address of the client and the path asked for. Whether yours do depends on what goes wrong, so look with `docker compose logs caddy` after a test and decide whether to shorten the limit. The other services (gateway, router, tiles, info, feeds) are set to log nothing. If you put anything in front of Caddy, check what that logs.

### Each publisher's terms

By running the service you accept the terms of each publisher whose data you chose, and you keep the credits (below). The credits are also in `info.json`, in the planner's Sources and licences page and, for the app, under Credits from this service.

## 9. Credits and licences

- **OpenStreetMap contributors, Open Database Licence (ODbL) 1.0**, for the map, the place lists, the routes, the tiles, the walking network and the timetable's base map. Wherever the service serves data to anyone, including the public app and planner files, a notice must go with it: the planner's credits page and `info.json` carry "Map data © OpenStreetMap contributors, ODbL 1.0" with the link <https://www.openstreetmap.org/copyright>. Serving routes to family or friends counts as use "to persons other than you" in the licence's terms, so keep the notice in place for them too.
- **Offer of the data or the method (ODbL).** The routing graph, the place lists and the tiles are databases derived from OpenStreetMap. If you serve them to anyone but yourself, the licence asks you to offer the database or the method used to make it. The method is documented here and in the repository: `server/own/build-graph.sh` builds the graph from the Geofabrik extract with the Valhalla version pinned in `versions.env` (the same version must serve it), and `server/README.md` describes the place lists, packs and walking network. The credit line in `info.json` points to them. Keep the repository, or a copy of those files, available to the people you serve.
- **GeoNames, Creative Commons Attribution 4.0** (<https://creativecommons.org/licenses/by/4.0/>), for postcodes. The credit names GeoNames and the licence, says the data was modified (it is split into area packs) and carries the statement "Contains Royal Mail data Royal Mail copyright and database right 2022". The source is <https://download.geonames.org/export/zip/>.
- **Scottish Road Works Register, Open Government Licence v3.0**, fetched twice a day. The register's open data page gives no statement of its own, so the default one is used: "Contains public sector information licensed under the Open Government Licence v3.0."
- **Traffic Wales**, polled every five minutes. Its developer terms require it to be credited and say access may be revoked if use degrades its service. Its website licence excludes "logos, maps and data therein", so whether the feed itself is under the Open Government Licence is not confirmed. The credit says so. Choose it only if you accept that, and expect it to stop working without notice.
- **Transport for Greater Manchester**, for the timetable, "Contains Transport for Greater Manchester data. Contains OS data © Crown copyright and database right 2025", under the Open Government Licence v3.0. The timetable and walking network are ODbL databases of OpenStreetMap-derived data.
- **Protomaps**, for the basemap behind the tiles, with the OpenStreetMap credit above.

Live Traffic Scotland is not included: it needs registration and approval.

## 10. Check privacy

- The web server has no access log directive and the bundled services print nothing. Docker keeps Caddy's own start-up, certificate and error messages (section 8 says how much, and how to look). Request bodies are never written to disk. Check that nothing you put in front of it logs.
- No company-run tunnel or proxy sits in front of it.
- The bundle makes no call to its makers. The contacts it does make, all on your behalf and none to a service the makers run, are:
  - the certificate authority (Let's Encrypt by default), to get and renew the certificate;
  - the image registries (Docker Hub and GitHub Container Registry), when you pull the images;
  - GitHub, when you clone or update the bundle;
  - Geofabrik, when you build the map;
  - GeoNames, when you fetch postcodes;
  - Transport for Greater Manchester, daily, if you chose the timetable;
  - Traffic Wales, every five minutes, if you chose Welsh reports;
  - the Scottish Road Works Register, twice a day, if you chose Scottish road works, and any host it passes the request on to;
  - a one-off download of a Protomaps basemap, if you make map tiles.
- Everything except the web app's and planner's own fixed files is refused without the key, on every address, including the information file. The public files are the apps themselves and carry no data of yours.
- If you run it for others, tell them what you can see (section 8).

## 11. When the app shows an error

### This app connects only over HTTPS. Use an address that starts with https://.
The address starts with http. Use the address setup shows, which always starts with https.

### Enter the address as setup shows it, such as https://nav.example.org/rendezvous/.
The address has a password, a question mark or a hash in it, or is not a web address. Use the one in the pairing link, with the path `/rendezvous/`.

### This key is not complete. Paste it again, or open the pairing link.
The key is 43 characters. Copy it again from `.env`, or use the pairing link.

### This pairing link is not complete. Ask whoever runs the service for a new one.
The link was cut short. Run `node evenway.mjs pair` and send it again.

### You are offline. {Connecting / Finding a route / …} needs a connection.
The phone has no connection. Connect and try again.

### {host} cannot be reached. Check your connection, and that the service is running.
Check `docker compose ps` on the service, that the domain points at it, and that ports 80 and 443 are open.

### {host} did not answer in time. Try again in a minute.
The service is slow or starting. Building a graph on the same machine makes it slow.

### {host} did not accept this key. If the key was changed, open the new pairing link.
The key was rotated, or the link is old. Run `node evenway.mjs pair` and open the new link.

### The certificate of {host} is not trusted, so nothing was sent. The service needs a certificate from a public authority, such as Let's Encrypt.
Caddy has not yet got a certificate. Check the domain points at the machine and that port 80 is open, then look at `docker compose logs caddy`.

### {host} tried to send this request on to {target host}. This app does not follow redirects, so nothing was sent there.
Something in front of the service redirects to another address. Remove it, or use the final address.

### {host} answered with a redirect. This app does not follow redirects, so nothing was sent on.
The same, for a redirect to the same host. Use the address it redirects to.

### No service answers at {address}. Check the address, including the part after the name, such as /rendezvous/.
The path is missing or wrong. It must be `/rendezvous/`.

### {host} answered, but not as a navigation service does. Check the address.
Something else answers at that address. Check the domain points at this machine.

### {host} runs a version of the service this app cannot use. Whoever runs it can update it.
Update the bundle (section 6).

### {host} is busy. Try again in a minute.
The service limits each address to a small number of requests a minute. Wait.

### {host} had a problem ({status}). Try again later.
Run `docker compose ps`. A 502 or 503 usually means the map has not been built or imported yet. The router and gateway log nothing; to see the router's messages, comment out its `logging:` lines in `compose.yaml` while you look, then put them back.

### This planner runs on one service, the one that served this page. Open the planner at the address of the service you want to use.
You pasted a link or address for another host. Open the planner at that service's own `/planner/` address.

### This copy of the planner is published software and runs on no service.
You opened the copy on a static host. Run the planner on your own service (sections 4 and 5).

### {host} does not offer this.
The service has not been given that feature: map tiles, the timetable, search packs or traffic reports. Add it (section 4) and it appears under What it offers.
