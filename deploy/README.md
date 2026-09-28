# Deploying the hosted proxy

The proxy serves users at `https://car-proxy.berrydev.co.uk` and
`https://flight.berrydev.co.uk` — a DigitalOcean VPS (Ubuntu 24.04,
178.128.168.63) running one container via Docker Compose:

- **proxy** — the FastAPI app. No published ports; reachable as `proxy:8000`
  from the host's separately managed reverse proxy over the existing
  `connect-remote_default` network. That host proxy terminates TLS and forwards
  both hostnames to the container. It MUST keep access logs disabled for these
  two hostnames because request bodies carry credentials.

The proxy is stateless for user data (see `/DECISIONS-LOG.md`): no database,
no credentials at rest. Restarts and redeploys lose nothing but the in-memory
session cache — the next request from each user just logs in afresh. The one
volume (`proxy-shapes`) holds two anonymous files: the vehicle-model
field-name list (`shapes.json` — names + types only, never values, see
`backend/app/shape_capture.py`) and the warning-fire counts
(`warning-counts.json` — brand:region:warning_key → count, no account link,
no values, no timestamps, see `backend/app/warning_counts.py`). Both are
disclosed in PRIVACY.md. Set `SHAPES_DEBUG_TOKEN` in the compose environment
to make `GET /debug/shapes` readable with the `X-Debug-Token` header — it
returns both collections — otherwise the endpoint answers 404:

```sh
curl -s -H "X-Debug-Token: $SHAPES_DEBUG_TOKEN" \
  https://car-proxy.berrydev.co.uk/debug/shapes | jq .warning_counts
# {} until a car actually reports a fault — every specimen we hold is healthy.
```

## One-time server setup

1. Create DNS A records for `car-proxy.berrydev.co.uk` and
   `flight.berrydev.co.uk` pointing to `178.128.168.63`, and configure the
   separately managed host reverse proxy to terminate TLS and forward both
   hostnames to `proxy:8000` on `connect-remote_default`.
2. SSH in as root and work through [server-setup.sh](server-setup.sh)
   **section by section** — it sets up the firewall, unattended upgrades,
   Docker, and the `deploy` user, then (commented out, run last, only after
   verifying `ssh deploy@…` works) disables root SSH login and password auth.

## First deploy

As the `deploy` user:

```sh
git clone https://github.com/jack-berry/connect-remote.git
cd connect-remote
GIT_COMMIT=$(git rev-parse --short HEAD) docker compose up -d --build
```

Verify from anywhere:

```sh
curl https://car-proxy.berrydev.co.uk/healthz
# {"ok":true,"commit":"<sha>"}   <- sha matches what you just deployed
```

The host-managed reverse proxy must be ready before the first request.

## Deploying an update

```sh
ssh deploy@car-proxy.berrydev.co.uk
cd connect-remote
git pull
GIT_COMMIT=$(git rev-parse --short HEAD) docker compose up -d --build
curl -s https://car-proxy.berrydev.co.uk/healthz   # confirm the new sha
```

`docker compose up -d --build` rebuilds and replaces the proxy container.
Keep the `connect-remote_default` network: it is created by this compose
project and is used by the host-managed reverse proxy. Do not run
`docker compose down` here while other containers are attached, because it
will fail and the network must remain available. After the host proxy has
migrated, run `docker compose up -d --remove-orphans` once to remove the old
Caddy container from this stack.

There is a brief (~seconds) proxy outage while the container swaps. Clients
retry, and the session cache being dropped only costs each user one fresh
login.

## Logs & operations

```sh
docker compose logs -f proxy    # method/path/status/latency lines only
docker compose ps               # health status ("healthy" = /healthz OK)
docker compose restart proxy    # drops session cache; users just re-login
```

The proxy never logs request bodies, headers, or query strings — nothing
credential-shaped reaches the logs. Keep it that way when adding log lines.

On boot the proxy logs one shape-capture persistence line — `ACTIVE` or
`DEGRADED (memory-only)` with the reason. Check it after every deploy. A
fresh `proxy-shapes` volume is writable from first boot (the image owns
`/data` as appuser); a volume created by a pre-Jul-19 image is root-owned
and needs a one-time
`docker compose exec -u root proxy chown appuser /data`.

## Rollback

```sh
git log --oneline -5
git checkout <known-good-sha>
GIT_COMMIT=$(git rev-parse --short HEAD) docker compose up -d --build
```
