import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extract, generateReport, summarize } from "./aggregate";

test("canonical token counts take precedence without adding token subsets twice", () => {
  const usage = extract({
    timestamp: "2026-12-12T00:00:00+08:00",
    tokens: { input_tokens: 999, output_tokens: 999, total_tokens: 1998, cached_tokens: 999 },
    token_breakdown: { total_tokens: 110, input: { total_tokens: 100, cache_read_tokens: 80, cache_write_tokens: 5 }, output: { total_tokens: 10, reasoning_tokens: 4 } },
  });
  expect(usage).toMatchObject({ timestamp: "2026-12-11T16:00:00.000Z", input: 100, output: 10, total: 110, cached: 80, cacheWrite: 5, reasoning: 4 });
});

test("legacy counts and missing measurements produce correct totals and averages", () => {
  const rows = [extract({ tokens: { input_tokens: 10, output_tokens: 5, cached_tokens: 7 }, latency_ms: 100, ttft_ms: 0 }), extract({ failed: true, latency_ms: -1, timestamp: "invalid" })];
  expect(summarize(rows)).toMatchObject({ requests: 2, failures: 1, total: 15, cached: 7, averageLatencyMs: 100, averageTtftMs: 0 });
  expect(rows[1].timestamp).toBeNull();
  expect(summarize([]).averageLatencyMs).toBeNull();
});

test("report handles empty batches and bad data, excludes secrets, and safely embeds labels", async () => {
  const root = await mkdtemp(join(tmpdir(), "cpa-aggregate-test-"));
  try {
    const input = join(root, "input"), output = join(root, "report");
    const malicious = '</script><script>alert("test")</script>';
    await Bun.write(join(input, "one.json"), JSON.stringify([{ model: malicious, provider: "codex", tokens: { total_tokens: 12 }, api_key: "SECRET_VALUE", response_headers: { authorization: "SECRET_HEADER" } }, null]));
    await Bun.write(join(input, "empty.json"), "[]");
    await Bun.write(join(input, "broken.json"), "[");
    await Bun.write(join(input, "object.json"), "{}");
    const result = await generateReport(input, output);
    expect(result).toMatchObject({ filesFound: 4, filesRead: 2, totals: { requests: 1, total: 12 } });
    expect(result.warnings).toHaveLength(3);
    expect(result.byModel[malicious].requests).toBe(1);
    expect(result.byDay.Unknown.requests).toBe(1);
    const html = await readFile(join(output, "index.html"), "utf8");
    expect(html).not.toContain(malicious);
    const embedded = html.match(/<script id="report-data" type="application\/json">([\s\S]*?)<\/script>/)?.[1];
    expect(embedded).toBeDefined();
    const payload = JSON.parse(embedded!);
    expect(payload.records).toHaveLength(1);
    expect(payload.records[0]).toMatchObject({ model: malicious, total: 12 });
    expect(payload.summary.totals.requests).toBe(1);
    for (const file of ["index.html", "summary.json", "usages.json"]) {
      const text = await readFile(join(output, file), "utf8");
      expect(text).not.toContain("SECRET_VALUE");
      expect(text).not.toContain("SECRET_HEADER");
    }
    expect(JSON.parse(await readFile(join(output, "usages.json"), "utf8"))[0].model).toBe(malicious);
  } finally { await rm(root, { recursive: true, force: true }); }
});
