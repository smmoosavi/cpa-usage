# CPA usage

Usage and quota dashboards with automatic collection. Requires **Bun 1.4.4+**.

## Run

Put `cpa-usage`, `.env`, and `data/` in one directory. Set `.env`:

```dotenv
MANAGEMENT_PASSWORD=your-management-password
CPA_MANAGEMENT_URL=http://localhost:8317/v8/management
```

```sh
bun ./cpa-usage
bun ./cpa-usage --help
```

Open **http://localhost:41053**. Optional settings: `HOST`, `PORT`, `DATA_DIR`.
The server binds to `127.0.0.1` by default. To access it from another machine,
configure `HOST` or use your existing reverse proxy.

Usage drains continuously, waiting 10 seconds when empty. Quotas refresh at startup
and every 10 minutes, with up to two retries per failed request. Endpoint failures
keep the app running. The UI refreshes automatically and preserves filters.
Quota history also uses valid Codex response headers from usage batches. Dots show
their source on hover; API polls cover idle accounts and missing headers. Existing
saved batches are indexed automatically. Freshness follows the latest observation,
while API polling errors remain visible separately.

Raw JSON and the rebuildable SQLite index live in `data/`. Existing `usage/` and
`quota/` directories are imported automatically, with originals preserved. No
import or report-generation command is needed. Stop with Ctrl+C.

## Report-only mode

```sh
bun ./cpa-usage --no-collect   # reports without contacting CPA
bun run dev --no-collect     # local report development
bun ./cpa-usage --collect    # explicitly enable collection
```

Collection defaults to enabled. Set `COLLECT=false` or `NO_COLLECT=true` in `.env`
to disable it; `COLLECT=true` or `NO_COLLECT=false` enables it. Values accept
`true`/`false` or `1`/`0`. If both variables are set, `NO_COLLECT` takes precedence.
CLI flags override the environment; the last flag wins. `--collect=false` and
`--no-collect=false` are also supported.

Report-only mode still indexes local history and refreshes the UI. No management
password is needed. Point `DATA_DIR` at your local copy of the server's data.

## Development

```sh
cp .env.example .env  # fill in MANAGEMENT_PASSWORD
bun run dev
bun test
bun run build
```

The build produces a single executable JavaScript file, **`cpa-usage`**, containing
the server, UI, and dependencies. Production needs only Bun, that file, `.env`, and
`data/`. No package installation or `node_modules` required.

CI tests and builds pull requests and pushes to `main`. Pushing a tag without `/`
(for example, `v1.0.0`) creates a GitHub release with the validated `cpa-usage`
file and generated release notes.
Download it and run `bun ./cpa-usage` (or `chmod +x cpa-usage` to run it directly).

## Docker Compose (Bun)

See [Docker deployment](docs/docker.md) for bind mounts and connecting to CPA in
another container.

## systemd

On Linux with systemd, install from the built app in its final location:

```sh
./cpa-usage service install
# Or pin collection mode in the service command:
./cpa-usage service install --no-collect  # --collect enables collection
./cpa-usage service enable    # start at login
./cpa-usage service start     # start now
./cpa-usage service info      # installed path and unit contents
./cpa-usage service status
journalctl --user -u cpa-usage -f
# After replacing the app file:
./cpa-usage service restart
```

Also supports `service stop` and `service disable`. Installation writes
`~/.config/systemd/user/cpa-usage.service` (or uses `XDG_CONFIG_HOME`) and reloads
systemd. It uses the current Bun executable and the app file's directory as its
working directory, so Bun loads the `.env` beside the app and `data/` stays there.
Run `service install` again if you move the app or Bun. No sudo is needed.
Collection flags are saved in `ExecStart` and override `.env`. Without flags,
the service runs without collection arguments and follows `.env` (enabled by default).

`./cpa-usage service uninstall` stops and disables the service, removes its unit,
and reloads systemd. The app, `.env`, and data are preserved.

To start at boot and keep running after logout, enable lingering once:

```sh
loginctl enable-linger "$USER"
```
