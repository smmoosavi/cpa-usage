# CPA usage collector

Requires [Bun](https://bun.sh). No dependencies to install.

Set `MANAGEMENT_PASSWORD` in `.env` (see `.env.example`), then run:

```sh
bun start
```

Bun loads `.env` automatically. The collector requests the local CPA usage queue
immediately, then every 10 seconds, and exits when the endpoint returns an empty
array. Run it again whenever you want to drain newly queued usage.

Every successful response, including the final empty array, is saved verbatim to
a separate timestamped JSON file in `usage/`. Files are saved before parsing.
Both `.env` and `usage/` are ignored by Git.

Optional environment variables:

| Variable | Default |
| --- | --- |
| `CPA_USAGE_URL` | `http://localhost:8317/v8/management/observability/usage/queue` |
| `CPA_USAGE_DIR` | `usage` |
| `CPA_USAGE_INTERVAL_MS` | `10000` |

Request, storage, and unexpected response errors stop the collector with a nonzero
exit code. Requests time out after 30 seconds. Responses already saved remain on
disk. If the endpoint removes items when fetched, an interruption between fetching
and saving can lose that batch; the collector cannot make those two steps atomic.
