import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";

type RecordData = Record<string, any>;
export type Usage = {
  timestamp: string | null; model: string; provider: string; failed: boolean;
  input: number; output: number; total: number; cached: number; cacheWrite: number;
  uncached: number; unclassified: number;
  reasoning: number; latency: number | null; ttft: number | null;
};
const number = (...values: unknown[]): number | null => {
  for (const value of values) if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  return null;
};
const label = (value: unknown) => typeof value === "string" && value ? value : "Unknown";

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
    timestamp: Number.isFinite(time) ? new Date(time).toISOString() : null,
    model: label(raw.model), provider: label(raw.provider), failed: raw.failed === true,
    input, output, total, cached, cacheWrite,
    uncached: number(breakdown.input?.uncached_tokens) ?? Math.max(0, input - cached - cacheWrite),
    unclassified: number(breakdown.unclassified_tokens) ?? Math.max(0, total - input - output),
    reasoning: number(breakdown.output?.reasoning_tokens, tokens.reasoning_tokens) ?? 0,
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

function group(records: Usage[], key: (record: Usage) => string) {
  const groups = new Map<string, Usage[]>();
  for (const record of records) {
    const name = key(record);
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name)!.push(record);
  }
  return Object.fromEntries([...groups].sort(([a], [b]) => a.localeCompare(b)).map(([name, rows]) => [name, summarize(rows)]));
}

export async function generateReport(inputDirectory: string, outputDirectory: string) {
  const files = (await Array.fromAsync(new Bun.Glob("*.json").scan({ cwd: inputDirectory, onlyFiles: true }))).sort();
  const records: Usage[] = [];
  const warnings: string[] = [];
  let filesRead = 0;
  for (const file of files) {
    let rows: unknown;
    try {
      rows = JSON.parse(await readFile(join(inputDirectory, file), "utf8"));
      if (!Array.isArray(rows)) throw new Error("Expected a JSON array");
    } catch {
      warnings.push(`${file}: could not read a JSON array (the file may still be writing)`);
      continue;
    }
    filesRead++;
    for (const [index, raw] of (rows as unknown[]).entries()) {
      if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
        warnings.push(`${file}: item ${index + 1} is not an object`);
        continue;
      }
      records.push(extract(raw));
    }
  }
  records.sort((a, b) => (a.timestamp ?? "").localeCompare(b.timestamp ?? ""));
  const summary = {
    generatedAt: new Date().toISOString(), filesFound: files.length, filesRead, warnings,
    totals: summarize(records),
    byModel: group(records, record => record.model),
    byProvider: group(records, record => record.provider),
    byDay: group(records, record => record.timestamp?.slice(0, 10) ?? "Unknown"),
    byHour: group(records, record => record.timestamp ? `${record.timestamp.slice(0, 13)}:00:00Z` : "Unknown"),
  };
  const template = await readFile(new URL("./report.html", import.meta.url), "utf8");
  const marker = '<script id="report-data" type="application/json">null</script>';
  if (!template.includes(marker)) throw new Error("Report template is missing its data placeholder.");
  const embedded = JSON.stringify({ records, summary }).replace(/[<>&\u2028\u2029]/g, character => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`);
  await mkdir(outputDirectory, { recursive: true });
  await Bun.write(join(outputDirectory, "usages.json"), JSON.stringify(records, null, 2) + "\n");
  await Bun.write(join(outputDirectory, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
  await Bun.write(join(outputDirectory, "index.html"), template.replace(marker, () => `<script id="report-data" type="application/json">${embedded}</script>`));
  return summary;
}

if (import.meta.main) {
  try {
    const input = process.argv[2] ?? process.env.CPA_USAGE_DIR ?? "usage";
    const output = process.argv[3] ?? "report";
    const summary = await generateReport(input, output);
    console.log(`Extracted ${summary.totals.requests} requests from ${summary.filesRead}/${summary.filesFound} files. Report: ${join(output, "index.html")}`);
    for (const warning of summary.warnings) console.warn(warning);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
