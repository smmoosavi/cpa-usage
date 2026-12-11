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

Every successful response, including empty arrays, is saved verbatim to
a separate timestamped JSON file in `usage/`. Files are saved before parsing.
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
- `report/summary.json`: overall totals and breakdowns by model, provider, and UTC day.
- `report/index.html`: a self-contained HTML report; open directly in a browser.

Open **`report/index.html`** for the populated report. Its data, styles, and scripts
are embedded in that single file, so you can copy it anywhere and open it offline.

The root **`report.html`** also works as an offline viewer. Use **Open JSON** or drop
`usages.json` or raw queue JSON files onto the page. Importing replaces the current
snapshot; select multiple files together to combine batches. **Download HTML**
saves a standalone copy containing the loaded data, with credentials and headers
excluded. The viewer includes search, model/provider/status/date filters, token
charts, pagination, and light/dark themes. Empty and invalid inputs show a clear
message.

No server, network requests, or dependencies are required. Reports are snapshots:
rerun the aggregation command to include new usage. Generated reports are ignored
by Git. Custom input and output directories are supported:

```sh
bun run aggregate ./usage ./report
```

Every saved entry counts once, including failures; entries are not deduplicated.
Canonical `token_breakdown` counts take precedence over legacy `tokens` fields.
Cache reads and reasoning are subsets, not extra tokens to add to totals. Missing
token counts count as zero; missing latency values are excluded from averages.
Dates are normalized to UTC. Invalid dates appear as Unknown and are excluded by
date filters. Malformed files or non-object entries are skipped with warnings in
the console, summary JSON, and HTML. Rerun if a file was still being written.

Run the aggregation tests with `bun test`.
