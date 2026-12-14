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

To troubleshoot requests or collection failures, set `LOG_LEVEL=debug` in `.env`
and restart the app. Debug output shows request URLs, status codes, and timings,
with account IDs for quota requests. The default level is `info`; use `warn` or
`error` for less output.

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

## Estimated API token cost

The usage dashboard estimates USD API token cost from the
[LiteLLM pricing catalog](https://github.com/BerriAI/litellm/blob/main/model_prices_and_context_window.json).
Pricing downloads at startup and every 24 hours, independently of CPA collection.
`COLLECT=false` prevents usage and quota collection; it still allows pricing downloads.
Set `PRICING=false` to disable pricing downloads as well and use saved prices offline.

Immutable daily pricing observations live in `data/pricing/`, excluded from Git.
Each snapshot records its observation time, pinned LiteLLM commit, source URL,
and SHA-256 hash of normalized prices. Back up these files with your usage history.
Failed refreshes retain saved prices and retry after an hour. Without a valid saved
snapshot, the dashboard shows **Cost unavailable** and continues reporting usage.
Unknown models, unsupported tiers, missing rates, and incomplete token counts remain
**Unpriced**; partial totals show how many requests were priced.

Each request uses the latest snapshot observed by its timestamp. Requests older
than the first snapshot (or without a timestamp) use the earliest saved prices,
explicitly marked as an assumption. Observations do not establish when a provider
actually changed its prices. Existing estimates can change if earlier pricing
history is imported; raw token records remain unchanged.

Estimates separate uncached input, cache reads/writes, and output, applying served
service tiers and supported long-context rates. Reasoning already included in
output is not charged twice. Codex models use OpenAI catalog entries; Claude uses
Anthropic entries. Other providers require an exact catalog provider match.
Cache writes without duration details use the base cache-write rate. These are
API token equivalents, excluding tool fees, regional surcharges, and subscription
charges. They are estimates rather than invoices.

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

Run `./cpa-usage compose init` to create a minimal `compose.yaml` beside the app.
See [Docker deployment](docs/docker.md) for bind mounts and connecting to CPA in
another container.

## systemd

See [systemd deployment](docs/systemd.md) for installing the user service,
viewing logs, and keeping collection running after logout.

## Account allowance value

The **Account value** tab estimates the API-equivalent USD value of a full weekly
5-hour, or monthly allowance independently for each account and reset window. The browser
matches account-linked request costs to quota observations and calculates
`matched cost × 100 / consumed percentage points`. Values assume a constant
allowance value within that window; weekly, 5-hour, and monthly estimates overlap and must
not be added together. Filters select windows overlapping the chosen UTC dates.

One observation, no measurable consumption, no matching cost, or unpriced matching
requests leaves a window **Unestimated**. Quota decreases and unknown percentages
break observation segments. Missing usage or consumption outside this collector
can underestimate value; small quota changes are sensitive to rounding. These are
API token equivalents, not subscription prices. No estimates carry across windows.

Usage records expose `authIndex` (null when absent in raw history). Both
`GET /api/usage/requests` and `GET /api/usage/summary` accept an `account` filter.
Existing saved raw history is reindexed automatically to recover account IDs.
The tab reads the existing paginated request and quota endpoints; the API does not
calculate allowance values.
