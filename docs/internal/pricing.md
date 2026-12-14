# API token cost estimates

The dashboard estimates equivalent API token cost in USD using the
[LiteLLM pricing catalog](https://github.com/BerriAI/litellm/blob/main/model_prices_and_context_window.json).
It does not represent actual subscription charges or an invoice. There is no
bundled baseline pricing file.

## Storage

All paths below are relative to `DATA_DIR` (default: `data/`). Runtime data is
excluded from Git; this documentation is committed source documentation.

| Path | Contents and role |
| --- | --- |
| `pricing/<observation-time>-<hash-prefix>.json` | Immutable normalized pricing observation. The timestamp replaces colons and periods with hyphens; the hash prefix is the first 12 SHA-256 characters. |
| `pricing/*.json.tmp` | Temporary file written before atomically renaming a successful snapshot to `.json`. Temporary files are ignored on load. |
| `usage/*.json` | Original collected usage records. Pricing does not modify them. |
| `index.sqlite` | Rebuildable usage/quota index. Normalized usage includes pricing inputs; estimates are calculated when reporting, rather than stored as billed charges. |

Each pricing snapshot contains:

| Field | Meaning |
| --- | --- |
| `version` | Snapshot schema version, currently `1`. |
| `observedAt` | UTC time this installation downloaded and normalized the catalog. |
| `sourceUrl` | Raw LiteLLM catalog URL pinned to a Git commit. |
| `commit` | Full source Git commit SHA. |
| `hash` | SHA-256 of `JSON.stringify(models)`, identifying the normalized pricing content. Repeated observations of identical prices have the same hash. |
| `models` | Catalog model keys mapped to `{ provider, rates }`. Rates are USD per token, including supported tier/context/cache variants. |

Normalization retains usable `chat`, `completion`, and `responses` entries with
finite, nonnegative input and output token rates. Unsupported catalog metadata is
not copied. Loading validates the snapshot structure and content hash; invalid
files are skipped.

Snapshots are retained without automatic pruning. Back up `pricing/` alongside
usage history to preserve the observations used for estimates.

## Download and refresh lifecycle

1. Start serving after opening the local database. Load valid saved pricing
   snapshots and import/index history in the background alongside collectors.
   Reports may briefly show missing prices or incomplete history while loading.
2. Sort saved snapshots by observation time, then, if enabled, attempt a pricing
   refresh in the background, even when saved prices exist. Saved prices remain
   usable during the download.
3. Resolve the latest commit affecting the catalog through GitHub:
   `https://api.github.com/repos/BerriAI/litellm/commits?path=model_prices_and_context_window.json&per_page=1`.
4. Fetch the catalog at that exact revision:
   `https://raw.githubusercontent.com/BerriAI/litellm/<commit>/model_prices_and_context_window.json`.
5. Normalize and save a new immutable observation, including when prices have
   not changed. The combined network operation has a 30-second timeout.
6. After success, schedule the next refresh for 24 hours later. A one-minute
   timer checks whether it is due. The schedule is in memory; restarting triggers
   another startup refresh.
7. On download, validation, or save failure, retain existing observations and
   retry after one hour. Concurrent refresh calls share one in-flight task.
8. On shutdown, abort the download and wait for it to settle.

Pricing failures do not produce report API errors. With no valid saved catalog,
show **Cost unavailable** and continue displaying usage. With saved prices,
continue estimating; the latest observation is marked stale after 48 hours.

| Setting | Effect |
| --- | --- |
| `COLLECT=false` or `--no-collect` | Disable CPA usage/quota collection. Pricing downloads remain enabled by default. |
| `PRICING=false` | Disable pricing downloads. Saved observations still load and work offline. |
| `DATA_DIR` | Change the parent directory for usage, pricing, and the SQLite index. |

Pricing downloads use GitHub; they do not call or drain the CPA usage queue.

## Choosing rates and calculating cost

For a dated request, choose the latest snapshot with `observedAt` less than or
equal to the request timestamp. If the request predates all snapshots or has no
valid timestamp, use the earliest saved snapshot and mark `basis: "earliest"`.
Otherwise mark `basis: "observed"`. Observation dates do not establish when the
provider actually changed its prices. Importing earlier observations can change
estimates for existing usage.

Provider mappings are `codex` → `openai`, `claude` → `anthropic`, and `gemini` →
`gemini`. Other provider names pass through unchanged. Look up the
provider-qualified model key first, then the bare model key, requiring the entry's
provider to match. Unknown aliases are not guessed.

Service-tier precedence is `effective_service_tier`, `response_service_tier`,
`upstream_service_tier`, `service_tier`, then `default`. Supported values are
`default`, `standard`, `auto`, `priority`, `flex`, `batch`, and `ultrafast`;
nonstandard tiers need the corresponding catalog rates. Long-context thresholds
are selected from catalog input-token threshold fields and apply when input
exceeds the threshold.

The calculation is the sum of token counts multiplied by their USD-per-token
rates for uncached input, cache reads, cache writes, and output. Known 1-hour and
12-hour cache-write counts use their duration-specific rates; remaining writes
use the base cache-write rate. Reasoning tokens already included in output are
not charged again.

Missing counts, inconsistent token breakdowns, unknown models/tiers, and missing
required rates leave the request unpriced rather than free. An explicit zero
rate or a known zero-token count can produce a valid zero estimate. Aggregate
costs sum priced requests only; if none are priced, `costUsd` is `null`.

Estimates exclude tool fees, regional surcharges, and subscription charges. Cache
writes without duration details use the base rate. These limits apply even when
all requests have matching prices.

## HTTP API

No new application endpoint was added. Existing GET endpoints were extended;
there is no manual pricing-refresh endpoint.

| Endpoint | Added information |
| --- | --- |
| `/api/usage/summary` | `pricing` status plus cost fields in `totals`, `byDay`, `byHour`, `byModel`, and `byProvider`. Existing filters apply to the cost fields. |
| `/api/usage/requests` | A `cost` object on each normalized request row. Existing filtering and pagination remain in effect. |
| `/api/status` | A `pricing` object describing catalog availability and refresh state. |

Aggregate fields:

- `costUsd`: sum of available estimates, or `null` when no requests are priced.
- `pricedRequests`: requests with a non-null cost, including valid zero estimates.
- `unpricedRequests`: requests with a null cost, including unavailable-catalog cases.
- `assumedPriceRequests`: priced requests using the earliest-snapshot assumption.

Per-request `cost` fields:

- `usd`: estimated USD token cost, or `null`.
- `snapshot`: full normalized-content hash, or `null` without a catalog.
- `basis`: `"observed"`, `"earliest"`, or `null` without a catalog.
- `reason`: `null` on success; otherwise a reason such as `"Cost unavailable"`,
  `"Unpriced model"`, `"Missing token counts"`, `"Incomplete token breakdown"`,
  `"Unpriced service tier"`, `"Missing token rate"`, or `"Invalid cost"`.

Pricing status fields are `available`, `enabled`, `refreshing`, `lastCheckedAt`,
`observedAt`, `commit`, `sourceUrl`, `snapshots`, and `stale`. `lastCheckedAt` records
the last successful saved observation, not the last failed attempt; after startup
load it comes from the newest saved snapshot. `enabled` controls downloads and is
independent of whether saved prices are available.

## Glossary

| Term | Meaning |
| --- | --- |
| Price / rate | Amount in USD per token for a billing category and applicable conditions. Provider pages commonly display this per million tokens. |
| Pricing catalog | Collection of model rates and pricing variants from LiteLLM. |
| Snapshot / observation | Immutable local copy of normalized catalog prices at an observation time. |
| Estimated cost | Usage counts multiplied by selected rates; not an actual charge. |
| Service tier | Pricing/service level such as standard, priority, or flex. |
| Observed basis | Rates from the latest locally observed snapshot at or before the request timestamp. This is not a guarantee of historical provider pricing. |
| Earliest basis | Earliest saved rates assumed for a request predating pricing history or missing a timestamp. |
| Cost unavailable | No usable pricing catalog is available locally. |
| Unpriced | A catalog exists, but the request cannot be estimated from its data and the available rates. |
| Partial total | Sum covers priced requests while other requests are excluded. |
| Stale | Latest pricing observation is more than 48 hours old; saved rates remain usable. |

“Rating” is not a term used by this feature.

## Implementation references

- [Catalog download, normalization, storage, and calculation](../../src/pricing/catalog.ts)
- [Usage normalization and tier precedence](../../src/models/usage.ts)
- [Server lifecycle](../../src/server.ts)
- [Report aggregation](../../src/storage/store.ts)
- [HTTP response fields](../../src/api/handler.ts)
- [Dashboard labels and charts](../../src/web/usage.ts)
