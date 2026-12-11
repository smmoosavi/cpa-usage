# CPA usage collector

Requires [Bun](https://bun.sh). No dependencies to install.

Set `MANAGEMENT_PASSWORD` in `.env` (see `.env.example`), then run:

```sh
bun start
```

Bun loads `.env` automatically. The collector drains the local CPA usage queue
immediately, fetching batches without a delay until the endpoint returns an empty
array. It then waits 10 seconds and drains the queue again, repeating continuously.
Press Ctrl+C to stop.

Nonempty responses are saved verbatim to separate timestamped JSON files in
`usage/`. Empty arrays are not saved. Invalid responses are preserved for inspection
before the collector stops with an error.
Both `.env` and `usage/` are ignored by Git.

Optional environment variables:

| Variable | Default |
| --- | --- |
| `CPA_USAGE_URL` | `http://localhost:8317/v8/management/observability/usage/queue` |
| `CPA_USAGE_DIR` | `usage` |
| `CPA_USAGE_INTERVAL_MS` | `10000` |

Connection errors, timeouts, and unsuccessful HTTP responses are logged and retried
after 10 seconds (or `CPA_USAGE_INTERVAL_MS`). Requests time out after 30 seconds.
Storage and unexpected JSON response errors stop the collector with a nonzero
exit code. Responses already saved remain on
disk. If the endpoint removes items when fetched, an interruption between fetching
and saving can lose that batch; the collector cannot make those two steps atomic.

## Usage report

```sh
bun run aggregate
```

Reads saved JSON arrays in `CPA_USAGE_DIR` (default `usage/`) and writes:

- `report/usages.json`: extracted request data with credentials, identifiers, and headers excluded.
- `report/summary.json`: overall totals and breakdowns by model, provider, UTC day, and UTC hour.
- `report/index.html`: a self-contained HTML report; open directly in a browser.

Open **`report/index.html`** for the populated report. Its data, styles, and scripts
are embedded in that single file, so you can copy it anywhere and open it offline.

The root **`report.html`** also works as an offline viewer. Use **Open JSON** or drop
`usages.json` or raw queue JSON files onto the page. Importing replaces the current
snapshot; select multiple files together to combine batches. **Download HTML**
saves a standalone copy containing the loaded data, with credentials and headers
excluded. The viewer includes search, model/provider/status/date filters, token
charts, pagination, and light/dark themes. Daily and hourly stacked bar charts
split uncached input, cache reads, cache writes, and output. Hourly buckets include
the date; empty periods between observations show zero usage. Hover a bar for exact
counts. All existing model, provider, status, search, and date filters apply to
both charts. Empty and invalid inputs show a clear
message.

No server, network requests, or dependencies are required. Reports are snapshots:
rerun the aggregation command to include new usage. Generated reports are ignored
by Git. Custom input and output directories are supported:

```sh
bun run aggregate ./usage ./report
```

Every saved entry counts once, including failures; entries are not deduplicated.
Canonical `token_breakdown` counts take precedence over legacy `tokens` fields.
Cache reads/writes are input subsets, and reasoning is part of output; stacks do
not add these counts twice. Uncached input uses the canonical breakdown or falls
back to input minus cache reads/writes. Unclassified totals appear as Other tokens.
Older extracted JSON files still work; missing components are derived when possible. Missing
token counts count as zero; missing latency values are excluded from averages.
Dates are normalized to UTC. Invalid dates appear as Unknown and are excluded by
date filters. Malformed files or non-object entries are skipped with warnings in
the console, summary JSON, and HTML. Rerun if a file was still being written.

Run the aggregation tests with `bun test`.

## Quota history

```sh
bun run quota
```

Polls enabled Codex credentials immediately and every **10 minutes**, independently
of the usage queue collector. Run `bun start` and `bun run quota` in separate
terminals to keep both histories. Stop either with Ctrl+C. Connection failures,
timeouts, and HTTP errors are logged; quota polling keeps retrying. Each account
is collected independently, so a failed account or optional endpoint doesn't
prevent the others from being saved.

Each cycle discovers `/credentials` again, then uses `/requests/api-call` to read
Codex usage, subscription information, and available reset credits. The token
placeholder is resolved by CPA; credentials themselves are not saved. Raw response
envelopes, timestamps, account identity, and polling interval are saved to separate
JSON snapshots in `quota/`, which is ignored by Git. Both outer HTTP status and
upstream `status_code` are checked. Failed responses are recorded too.

After each cycle, the standalone report is rebuilt at **`report/quota.html`**.
Open it directly in a browser. It contains account, scope, window, and date filters,
observed remaining quota in green, and an ideal decline in red. Each reported
window starts at `reset time − duration`. Weekly, monthly (28–31 days), and 5-hour
windows are classified by their durations; additional model and code-review
limits are kept separate. Early resets truncate the old ideal line; delayed new
windows leave a gap. The report never assumes the next window starts immediately.
Unknown percentages stay unknown. Delayed starts and observations more than 1.5
polling intervals apart break the green line. Hover or focus a dot for its exact observation.
The ideal line after the last observation is dashed.

Reports are snapshots: reopen/reload the HTML after it is rebuilt. Early resets
and activation timing are inferred from reported window boundaries, with only
10-minute observation precision. No history is invented before collection starts.

```sh
bun run quota --once       # one collection cycle and report, then exit
bun run quota:report       # rebuild from saved quota snapshots without API calls
bun run quota:report ./quota ./report
```

`report/quota.json` contains the normalized chart data. The source
`quota-report.html` can open that JSON and download a portable HTML copy with the
data embedded. Raw upstream bodies, cookies, account tokens, and subscription
payloads are excluded from the generated report.

| Variable | Default |
| --- | --- |
| `CPA_MANAGEMENT_URL` | Origin of `CPA_USAGE_URL` + `/v8/management`, or `http://localhost:8317/v8/management` |
| `CPA_QUOTA_DIR` | `quota` |
| `CPA_QUOTA_INTERVAL_MS` | `600000` |
| `CPA_QUOTA_REPORT_DIR` | `report` |

Uses `MANAGEMENT_PASSWORD` from `.env`. Requests time out after 30 seconds; each
cycle runs without overlap. Subscription and reset-credit requests only read data;
no quota-reset or credit-consumption endpoints are called.
