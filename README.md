# CPA usage

`cpa-usage` collects token usage and account quotas from CLIProxyAPI (CPA) v8.
It saves your history locally and shows it in a dashboard that updates automatically.
You can track quota changes, estimate API costs, and see what each account’s full allowance is worth at API rates.

<!-- TODO: Add a dashboard screenshot here once the layout settles. -->

## Setup

### Configure CPA

Set a management password in CPA. Merge these settings into your CPA config and restart CPA.

```yaml
observability:
  usage:
    usage-statistics-enabled: true
    redis-usage-queue-retention-seconds: 3600
```

CPA keeps queued usage for up to one hour while the collector is offline.

### Run the dashboard

Install [Bun](https://bun.sh/) 1.4.4+ and download [`cpa-usage`](https://github.com/smmoosavi/cpa-usage/releases/latest).

Create `.env` beside `cpa-usage` with your CPA password and management URL.

```dotenv
MANAGEMENT_PASSWORD=your-management-password
CPA_MANAGEMENT_URL=http://localhost:8317/v8/management
```

Run from the same directory.

```sh
bun ./cpa-usage
```

Open [http://localhost:41053](http://localhost:41053). Press Ctrl+C to stop.

## Configuration

Edit `.env` and restart the app. See [example settings](.env.example). Run `bun ./cpa-usage --help` for command-line options.

Run `bun ./cpa-usage --version` to print the version shown in the report footer. GitHub Actions tag builds use the tag name. All other builds use `dev-<short-hash>` from the checked-out Git commit.

### Collection

The dashboard shows the latest 50 HTTP 401 and 403 failures under Authentication history. Matching endpoint failures within a quota poll share one entry. Upstream 401 and 403 responses wait until the next scheduled quota poll. Failed requests show the HTTP status and structured error code when available. Raw error messages stay out of the report.

By default, the app collects usage continuously and checks quotas at startup and every 10 minutes.
Hover over a quota point to see its source.

Disable collection to view saved reports without contacting CPA. No management password is required.

```dotenv
COLLECT=false
```

Override this setting for one run with either command.

```sh
bun ./cpa-usage --no-collect   # View saved reports
bun ./cpa-usage --collect      # Collect from CPA
```

Command-line flags take priority over `.env`. If set, `NO_COLLECT` overrides `COLLECT`.

### Pricing

The app downloads [LiteLLM prices](https://github.com/BerriAI/litellm/blob/main/model_prices_and_context_window.json) at startup and daily, even when collection is off.
Disable downloads to use only saved prices.

```dotenv
PRICING=false
```

To run fully offline, disable both collection and price downloads.

```sh
PRICING=false bun ./cpa-usage --no-collect
```

### Debug logging

Enable debug logging to see request URLs, status codes, timings, and quota account IDs.

```dotenv
LOG_LEVEL=debug
```

Use `info` (default), `warn`, or `error` for less detail.

### Network and storage

The dashboard listens on localhost by default. For remote access, set `HOST` to your server’s private IP or use a reverse proxy.

```dotenv
HOST=127.0.0.1
PORT=41053
DATA_DIR=./data
```

Back up `data/` to keep your history and saved prices.
To view a backup, point `DATA_DIR` at the copy and run with `--no-collect`.

## Deployment

- [Docker Compose](docs/docker.md) covers bind mounts and connecting to CPA in another container.
- [systemd](docs/systemd.md) covers installing the user service, viewing logs, and collecting after logout.

## Report settings

Open **Settings** to choose UTC or your browser’s local time zone and the first day of the week. The defaults are UTC and Monday. This browser remembers both choices.

The time zone controls timestamps, calendar ranges, usage totals by day and hour, and session days. **Last 24h** always covers 24 elapsed hours, even when the clocks change. The week setting controls **This week**, **Last week**, and weekly chart ticks. Neither setting changes the provider’s quota reset schedule or saved records.

## How estimates work

### Dashboard refreshes

Visible tabs refresh once a minute and when you return to the tab or reconnect.
Use Refresh to check sooner. Hiding a tab stops its requests. Collection continues on the server.

Quota and Account value share a compressed history snapshot in tab memory.
They keep observations outside the selected dates to identify refills accurately.
Later refreshes transfer only changed rows and deleted IDs. Account value also
loads a compact record of each dated request with an account and its estimated cost.
A page reload, server restart, or a gap beyond the last 64 change batches triggers
a fresh snapshot.

Usage and Sessions reuse unchanged request rows, timeline events, session bounds,
and summary groups. Each refresh uses the browser’s last report as its starting
point. If the server has evicted that report or restarted, it sends a fresh copy.
The regular API endpoints still return complete reports without `changes=1`.

### API cost

The dashboard multiplies input, cache, and output token counts by the model’s API rates.
It uses the latest prices saved at the time of each request. Earlier requests use the oldest saved prices.

Estimates are in USD and exclude subscriptions and tool fees.
Requests with missing rates or token counts appear as **Unpriced** and are excluded from totals.

### Sessions

Open **Sessions** to see the latest calendar day with recorded usage. Select an hour to zoom into its requests or a row to inspect models, failures, and parent sessions.
Each bar counts distinct sessions with requests in that hour. Sessions appear on days and hours with recorded requests. The compact timeline keeps sessions that cross midnight on the same row across days. Arrows mark sessions that extend beyond the selected period. Full span includes idle gaps between the first and last recorded requests across all days. Requests, tokens, failures, and costs cover only the selected period. Records without timestamps cannot be placed on the timeline. Requests without session IDs are counted separately.

### Account value

The dashboard matches request costs to quota changes for each account.
If 20% of a weekly allowance costs $10 at API rates, the estimated full allowance is $50.

Windows without measurable usage or complete pricing appear as **Unestimated**.
Five-hour, weekly, and monthly allowances overlap. Don’t add their values together.

## Releasing

From a clean branch, run `./release.sh 0.1.0-beta.2` with the next version.
The version must be newer than the one in that branch’s `package.json`. For
example, a hotfix branch at `1.15.3` can release `1.15.4` while `main` is at `1.20.0`.

The script checks local and remote tags and verifies that your branch includes
any commits on the same branch at `origin`. It updates `package.json`, runs tests, builds and smoke-tests the
CLI, then creates a local commit and annotated tag.

Run the printed push command after review, or add `--push` to the initial
invocation to publish immediately. Both push the current branch and the tag
together, creating the branch on `origin` if needed. GitHub Actions attaches `cpa-usage` to the release and marks
alpha, beta, and rc versions as pre-releases. Use a plain version such as
`0.1.0` for a stable release.
