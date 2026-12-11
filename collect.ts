import { mkdir } from "node:fs/promises";
import { join } from "node:path";

const password = process.env.MANAGEMENT_PASSWORD;
const url = process.env.CPA_USAGE_URL ?? "http://localhost:8317/v8/management/observability/usage/queue";
const directory = process.env.CPA_USAGE_DIR ?? "usage";
const interval = Number(process.env.CPA_USAGE_INTERVAL_MS ?? 10_000);

async function main() {
  if (!password) throw new Error("Set MANAGEMENT_PASSWORD in .env before running.");
  if (!Number.isSafeInteger(interval) || interval <= 0) {
    throw new Error("CPA_USAGE_INTERVAL_MS must be a positive integer.");
  }

  await mkdir(directory, { recursive: true });

  while (true) {
    let raw: string;
    try {
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${password}` },
        signal: AbortSignal.timeout(30_000),
        redirect: "error",
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`Queue request failed: HTTP ${response.status}`);
      }
      raw = await response.text();
    } catch (error) {
      console.error(`${error instanceof Error ? error.message : String(error)} Retrying in ${interval / 1000} seconds.`);
      await Bun.sleep(interval);
      continue;
    }

    let items: unknown;
    try { items = JSON.parse(raw); }
    catch { /* Preserve invalid responses below for inspection. */ }
    if (Array.isArray(items) && items.length === 0) {
      console.log(`Queue is empty. Waiting ${interval / 1000} seconds.`);
      await Bun.sleep(interval);
      continue;
    }

    // Preserve nonempty and invalid responses verbatim before further processing.
    const filename = `${new Date().toISOString().replaceAll(":", "-")}-${crypto.randomUUID()}.json`;
    const path = join(directory, filename);
    await Bun.write(path, raw);

    if (!Array.isArray(items)) {
      throw new Error(`Expected a JSON array; response saved to ${path}`);
    }
    console.log(`Saved ${items.length} item(s) to ${path}`);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
