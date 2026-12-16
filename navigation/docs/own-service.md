# Run your own Evenway service

Evenway finds routes through a small service that you run yourself, so that only you, or whoever you choose to trust, can see where you are going. This guide sets one up with Docker Compose on a home server or a rented server, reached over HTTPS and paired with your phone by a link.

You need to be comfortable with a terminal and with pointing a domain name at a machine. Allow an afternoon the first time, most of it waiting for the map to build.

## 1. What you are setting up

A small service that calculates your routes and serves postcodes, place lists and traffic files. It covers Great Britain and Northern Ireland.

Whoever runs the machine, and its hosting company if you rent one, can see the start and end of the routes asked for, the IP address and the time. The app's makers run no service and see nothing. If you run it for others, tell them this.

The service has one secret, a key. The apps send it with every request to your service and to nowhere else.

The service also serves the Evenway web app at its address, so the pairing link can open a page. That page, and only the app's own fixed files (its pages, scripts, styles and place data that ship with the app), is public: it shows only that this host runs the app, never anyone's routes. Everything else needs the key: routes, postcodes, place lists, traffic files and the information file. Anything else, including a guessed address, is refused.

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
- Whether to build the map here or import one built elsewhere. Setup shows this machine's memory and disk and recommends one.

It then copies in the web app (building it from the checkout if needed), makes your key, writes it to `.env` (readable only by you) and prints the pairing link. After updating the bundle, refresh the web app with `node evenway.mjs web`.

Build or import the map:

```
sh build-graph.sh build            # on the service, or on a desktop
sh build-graph.sh import /path/to/graph    # on the service, with the data/graph folder of a map built elsewhere
```

The build downloads the United Kingdom extract from Geofabrik (about 2 GB), checks its published checksum, builds the tiles with the pinned Valhalla version, and runs a check before switching: the graph must drive on the left, honour motorway avoidance and honour an exclusion ring. If a check fails nothing is switched. After a build on a desktop, copy the whole `data/graph` folder to the service.

The full place lists were copied during setup if you chose them. For postcodes, run `node evenway.mjs postcodes`, which downloads the GeoNames file once. Then start everything:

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

## 6. Keep it running

- Map. Rebuild monthly with `sh build-graph.sh build`. The new map is checked, then switched in; the old one stays beside it as `data/graph-previous-...` for you to remove when you are happy.
- Feeds. Postcodes and the place lists change rarely; refresh postcodes with the command above. Welsh and Scottish reports refresh themselves.
- Upgrades. Update the bundle with `git pull`, run `node evenway.mjs sync-versions`, rebuild the map with `sh build-graph.sh build` (the map must always be built with the same Valhalla version the service runs), then `docker compose up -d`.
- Backups. Back up `.env`, which holds the key. Do not back up the map; it can be rebuilt.
- Without Docker. The same service runs under systemd with `server/own/systemd/install.sh`, using a Valhalla you install yourself and `systemd/build-graph-native.sh`. It is the fallback, with more steps to go wrong.

## 7. Lost a phone? Change the key

```
node evenway.mjs rotate-key
```

This makes a new key, restarts the web server and prints a new link. Every device, yours and anyone else's, then shows "did not accept this key" until it is paired again with the new link.

## 8. Credits and terms you accept as operator

By running the service you accept each publisher's terms for the data you chose. Keep the credits: the service lists them in `info.json`, and the app shows them.

- OpenStreetMap contributors, under the Open Database Licence (ODbL), for the map, the place lists and the routes.
- GeoNames, under Creative Commons Attribution 4.0, for postcodes, with the statement "Contains Royal Mail data Royal Mail copyright and database right 2022".
- Traffic Wales, under the Open Government Licence v3.0. Its feed may be withdrawn if it is used heavily, so choose it only if you want it. It is polled every five minutes.
- The Scottish Road Works Register, under the Open Government Licence v3.0, fetched twice a day.

Live Traffic Scotland is not included: it needs registration and approval.

## 9. Check privacy

- The web server has no access log and the bundled services log nothing; request bodies are never written to disk. Check that nothing you put in front of it logs.
- No company-run tunnel or proxy sits in front of it.
- The bundle makes no calls to anyone except Geofabrik when you build, GeoNames when you fetch postcodes, and the Welsh and Scottish publishers if you chose those feeds.
- Everything except the web app's own fixed files is refused without the key, on every address, including the information file. The public files are the app itself and carry no data of yours.
- If you run it for others, tell them what you can see. Duties for operators who run a service for other people, such as under data protection law, have not yet been reviewed for this guide: check them before you share it beyond your household.

## 10. When the app shows an error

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
Run `docker compose ps` and `docker compose logs valhalla`. A 502 or 503 usually means the map has not been built or imported yet.
