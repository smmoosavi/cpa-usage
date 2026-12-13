# Docker Compose with Bun

Put the built `cpa-usage` file, `.env`, and `compose.yaml` in one directory.
Create the data directory with `mkdir -p data`. No Dockerfile or dependency
installation is needed.

Generate the minimal host-network Compose file with:

```sh
./cpa-usage compose init
```

It writes `compose.yaml` beside the app and prints the command to add `HOST_UID`
and `HOST_GID` to `.env`. Existing files are left unchanged. It only creates the
file; run Compose yourself after configuring CPA and `.env` and creating `data/`.

## CPA prerequisites (v8)

Merge these settings into CPA's configuration and restart CPA:

```yaml
management:
  allow-remote: true
observability:
  usage:
    usage-statistics-enabled: true
    redis-usage-queue-retention-seconds: 3600
```

Set a management password in CPA and use it below. Keep CPA's published port
bound to `127.0.0.1:8317`. Docker forwarding can appear as a remote connection
even with host networking, so `allow-remote` is required. Usage statistics must
be enabled for the usage queue to receive records.
The retention setting keeps queued usage for up to one hour while the collector
is unavailable.

## Linux: use CPA's existing localhost port

For CPA published as `127.0.0.1:8317->8317`, use host networking. The Bun container
can then reach the host's localhost port directly.

Alternatively, save `compose.yaml` manually:

```yaml
services:
  cpa-usage:
    image: oven/bun:1.4.4
    user: "${HOST_UID:?Set HOST_UID in .env}:${HOST_GID:?Set HOST_GID in .env}"
    working_dir: /app
    command: ["bun", "/app/cpa-usage"]
    network_mode: host
    restart: unless-stopped
    stop_grace_period: 45s
    volumes:
      - ./cpa-usage:/app/cpa-usage:ro
      - ./.env:/app/.env:ro
      - ./data:/app/data
```

Set `.env`:

```dotenv
MANAGEMENT_PASSWORD=your-cpa-management-password
# Optional defaults:
# CPA_MANAGEMENT_URL=http://localhost:8317/v8/management
# HOST=127.0.0.1
# PORT=41053
# DATA_DIR=./data
```

Append your host user's numeric UID and GID to `.env`:

```sh
printf '\nHOST_UID=%s\nHOST_GID=%s\n' "$(id -u)" "$(id -g)" >> .env
```

The container runs as this user, so new files in `data/` belong to you. Create
`data/` as your normal user before starting Compose. If an earlier container
created root-owned data, stop it and fix ownership once:

```sh
sudo chown -R "$(id -u):$(id -g)" ./data
```

Use the management password configured in CPA. Bun loads `/app/.env` from the
working directory. Raw history and SQLite stay in the host's `./data/` directory.
The default `DATA_DIR=./data`
resolves to `/app/data` inside the container.

```sh
docker compose up -d
docker compose logs -f cpa-usage
# After replacing the built cpa-usage file:
docker compose restart cpa-usage
# Stop and remove the container; bind-mounted files remain:
docker compose down
```

Open `http://localhost:41053` on the server, or use your reverse proxy / Tailscale
Serve. Host networking needs no `ports:` mapping. Stop any existing systemd
collector before starting this one so only one app drains the queue.

## Alternative: share CPA's Docker network

To use bridge networking, find the network of your existing CPA container:

```sh
docker inspect cpa-cli-proxy-api-1 --format '{{json .NetworkSettings.Networks}}'
```

In `compose.yaml`, remove `network_mode: host`, add the following to the
`cpa-usage` service, and add the top-level `networks` section. Replace
`YOUR_CPA_NETWORK` with the network name from the command above.

```yaml
    ports:
      - "127.0.0.1:41053:41053"
    networks:
      - cpa

networks:
  cpa:
    external: true
    name: YOUR_CPA_NETWORK
```

Set these overrides in `.env` (uncomment them if present), then run
`docker compose up -d --force-recreate`:

```dotenv
CPA_MANAGEMENT_URL=http://cpa-cli-proxy-api-1:8317/v8/management
HOST=0.0.0.0
```

CPA must listen on `0.0.0.0:8317` inside its container and allow remote management
with the configured password. The host port can stay bound to `127.0.0.1`.
Containers on the shared network use CPA's container name and internal port;
`localhost` inside a bridge container refers to that container itself.
