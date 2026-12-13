# Security Policy

## Network Calls

rendezvous-kit makes outbound HTTP requests to:

- **Your routing engine** (Valhalla, ORS, GraphHopper, or OSRM) — the URL you configure
- **Overpass API** (`https://overpass-api.de/api/interpreter`) — for venue search

The offline engine skips default venue requests. Callers may supply their own providers. The library has no telemetry.

The separately hosted [planner](./docs/data.html) uses local estimates by default. It offers opt-in requests to ForgeSworn-hosted map, postcode and route services, user-configured providers and an optional user-configured room relay. Invitations contain a shared decryption key. Treat the entire link as sensitive. The organiser and participants share a capability, not an authenticated identity. Use an independent private channel to verify who is participating.

## API Keys

- **OpenRouteService** requires an API key, passed via the constructor. Keep it out of client-side bundles.
- **Valhalla, OSRM** are self-hosted and require no API key.
- **GraphHopper** API key is optional (only needed for the cloud service).

## Reporting a Vulnerability

If you discover a security vulnerability, please email **security@trotters.cc** rather than opening a public issue. We will respond within 48 hours.

## Supported Versions

Only the latest major version receives security fixes.
