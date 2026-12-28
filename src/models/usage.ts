import { failure } from "./failure";
type RecordData = Record<string, any>;
export type Usage = {
  statusCode?: number; errorCode?: string | null;
  authIndex?: string | null;
  sessionId?: string | null; parentSessionId?: string | null;
  timestamp: string | null; model: string; provider: string; failed: boolean;
  input: number; output: number; total: number; cached: number; cacheWrite: number;
  uncached: number; unclassified: number;
  reasoning: number; latency: number | null; ttft: number | null;
  serviceTier?: string; cacheWrite1h?: number; cacheWrite12h?: number;
  tokenCountsKnown?: boolean;
};
const number = (...values: unknown[]): number | null => {
  for (const value of values) if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  return null;
};
const label = (value: unknown) => typeof value === "string" && value ? value : "Unknown";
const sessionKey = (value: unknown) => typeof value === "string" && value.trim() ? Bun.SHA256.hash(value.trim(), "hex").slice(0, 24) : null;

export function extract(raw: RecordData): Usage {
  const tokens = raw.tokens ?? {};
  const breakdown = raw.token_breakdown ?? {};
  const input = number(breakdown.input?.total_tokens, tokens.input_tokens) ?? 0;
  const output = number(breakdown.output?.total_tokens, tokens.output_tokens) ?? 0;
  const total = number(breakdown.total_tokens, tokens.total_tokens) ?? input + output;
  const cached = number(breakdown.input?.cache_read_tokens, tokens.cache_read_tokens, tokens.cached_tokens) ?? 0;
  const cacheWrite = number(breakdown.input?.cache_write_tokens, tokens.cache_creation_tokens) ?? 0;
  const time = typeof raw.timestamp === "string" ? Date.parse(raw.timestamp) : NaN;
  return {
    authIndex: typeof (raw.auth_index ?? raw.authIndex) === "string" && (raw.auth_index ?? raw.authIndex).trim() ? (raw.auth_index ?? raw.authIndex).trim() : null,
    sessionId: sessionKey(raw.session_id), parentSessionId: sessionKey(raw.parent_session_id),
    timestamp: Number.isFinite(time) ? new Date(time).toISOString() : null,
    model: label(raw.model), provider: label(raw.provider), failed: raw.failed === true,
    ...(raw.failed === true ? failure(raw.fail?.status_code, raw.fail?.body) : undefined),
    input, output, total, cached, cacheWrite,
    uncached: number(breakdown.input?.uncached_tokens) ?? Math.max(0, input - cached - cacheWrite),
    unclassified: number(breakdown.unclassified_tokens) ?? Math.max(0, total - input - output),
    reasoning: number(breakdown.output?.reasoning_tokens, tokens.reasoning_tokens) ?? 0,
    serviceTier: label(raw.effective_service_tier ?? raw.response_service_tier ?? raw.upstream_service_tier ?? raw.service_tier ?? "default"),
    cacheWrite1h: number(tokens.cache_creation_1h_tokens, raw.cache_details?.ephemeral_1h_input_tokens) ?? 0,
    cacheWrite12h: number(tokens.cache_creation_12h_tokens, raw.cache_details?.ephemeral_12h_input_tokens) ?? 0,
    tokenCountsKnown: number(breakdown.input?.total_tokens,tokens.input_tokens)!==null&&number(breakdown.output?.total_tokens,tokens.output_tokens)!==null,
    latency: number(raw.latency_ms), ttft: number(raw.ttft_ms),
  };
}

export function summarize(records: Usage[]) {
  const sums = { requests: records.length, failures: 0, input: 0, output: 0, total: 0, cached: 0, cacheWrite: 0, uncached: 0, unclassified: 0, reasoning: 0 };
  let latency = 0, latencyCount = 0, ttft = 0, ttftCount = 0;
  for (const record of records) {
    sums.failures += Number(record.failed);
    for (const key of ["input", "output", "total", "cached", "cacheWrite", "uncached", "unclassified", "reasoning"] as const) sums[key] += record[key];
    if (record.latency !== null) { latency += record.latency; latencyCount++; }
    if (record.ttft !== null) { ttft += record.ttft; ttftCount++; }
  }
  return { ...sums, averageLatencyMs: latencyCount ? latency / latencyCount : null, averageTtftMs: ttftCount ? ttft / ttftCount : null };
}
