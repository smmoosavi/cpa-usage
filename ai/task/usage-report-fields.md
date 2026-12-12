# Usage report fields to consider

Status: ideas for later discussion; no implementation planned yet.

Beyond the existing model, provider, time, and token filters, these fields from
saved usage records could support useful filters, grouping, and charts.

| Area | Fields | Possible report features |
| --- | --- | --- |
| Account and credential | `source`, `auth_index`, `auth_id`, `auth_type` | Group requests and tokens by account; compare account load, failures, and quota history. |
| Outcome | `failed`, `fail` | Filter successful/failed requests; show failure rate over time. Inspect the `fail` structure before choosing error categories. |
| Performance | `latency_ms`, `ttft_ms`, `stream` | Filter streaming requests; compare latency and time to first token by model/account; show median and p95. |
| Model routing | `alias`, `model`, `response_model`, `endpoint`, `executor_type`, `access_provider` | Compare requested and returned models; group by route or execution path after confirming field meanings. |
| Reasoning | `reasoning_effort`, reasoning counts in `tokens` / `token_breakdown` | Compare effort levels, reasoning share, latency, and token use. |
| Service tier | `service_tier`, `upstream_service_tier`, `response_service_tier` | Compare requested and actual tiers, latency, and usage. |
| Cache | `cache_details`, `token_breakdown`, `tokens` | Explore cache hit rate and cache read/write share by model/account; extend existing token stacks where useful. |
| Sessions | `session_id`, `parent_session_id` | Group requests into sessions; compare session size and duration; explore parent/child relationships. |
| Request tracing | `request_id`, `trace_id`, `execution_id` | Search for individual requests and related executions; inspect retries or duplicate records before counting them. |
| Tools and search | `tool_usage_details`, `web_search_requests` | Group tool/search use by model, account, or session; compare token use and latency. |
| Client | `user_agent`, `client_ip`, `resolved_client_ip`, `x_forwarded_for` | Group by client application or originating machine after confirming address semantics. |
| Quota response headers | `response_headers` (`X-Codex-*`) | Link request usage to quota observations, plan, used percentage, reset time, and window duration. Header quota history is already implemented. |
| Record format | `accounting_version`, `generate`, `is_native_key` | Inspect meanings and consistency before deciding whether these need filters or diagnostic views. |

## Questions for later

- Start with account, outcome, reasoning effort, service tier, and streaming filters?
- Which dimensions need stacked bars, comparison tables, or drill-down views?
- Which fields are consistently present across providers and record versions?
- How should sessions and retries affect request counts?
- Keep missing values distinct from zero or false; confirm nested field semantics before aggregation.
- Keep raw `api_key` and credential material out of report APIs and exports. Consider masked client identities; expose account labels rather than credential hashes (`access_token_sha256`).

This list records candidate uses, not guarantees about field semantics. Revisit
representative records when selecting a feature; do not copy private values into
this document.
