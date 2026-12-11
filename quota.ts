import { mkdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { quotaAccounts, type QuotaResponse, type QuotaSnapshot } from "./quota-model";
import { generateQuotaReport } from "./quota-report";
export { extractQuota, responseBody, quotaAccounts, type QuotaPoint, type QuotaSnapshot, type QuotaResponse } from "./quota-model";

export type QuotaOptions = { base: string; password: string; directory: string; intervalMs: number; timeoutMs?: number };
export async function collectQuotaOnce(options: QuotaOptions): Promise<QuotaSnapshot[]> {
  const { base, password, directory, intervalMs } = options;
  const headers = { Authorization: `Bearer ${password}`, "Content-Type": "application/json" };
  const request = (path: string, init?: RequestInit) => fetch(`${base.replace(/\/$/, "")}${path}`, {
    ...init, headers, signal: AbortSignal.timeout(options.timeoutMs ?? 30_000), redirect: "error",
  });
  await mkdir(directory, { recursive: true });
  const credentials = await request("/credentials");
  if (!credentials.ok) { await credentials.body?.cancel(); throw new Error(`Credentials HTTP ${credentials.status}`); }
  const accounts = quotaAccounts((await credentials.json()).files);
  const snapshots: QuotaSnapshot[] = [];
  for (const account of accounts) {
    const header: Record<string, string> = {
      Authorization: "Bearer $TOKEN$", "Content-Type": "application/json",
      "User-Agent": "codex-tui/0.149.1 (Mac OS 26.5.2; arm64) iTerm.app/3.6.11 (codex-tui; 0.149.1)",
    };
    if (account.accountId) header["Chatgpt-Account-Id"] = account.accountId;
    const call = async (url: string, extra: Record<string, string> = {}): Promise<QuotaResponse> => {
      const observedAt = new Date().toISOString();
      try {
        const response = await request("/requests/api-call", {
          method: "POST", body: JSON.stringify({ authIndex: account.authIndex, method: "GET", url, header: { ...header, ...extra } }),
        });
        const raw = await response.text();
        let error = response.ok ? null : `Management HTTP ${response.status}`;
        if (!error) {
          try { const upstream = Number(JSON.parse(raw).status_code); if (!Number.isFinite(upstream) || upstream < 200 || upstream >= 300) error = `Upstream HTTP ${upstream}`; }
          catch { error = "Invalid API-call response JSON"; }
        }
        return { observedAt, statusCode: response.status, raw, error };
      } catch (error) {
        return { observedAt, statusCode: null, raw: null, error: error instanceof Error ? error.message : String(error) };
      }
    };
    const skipped: QuotaResponse = { observedAt: new Date().toISOString(), statusCode: null, raw: null, error: "No ChatGPT account ID available" };
    const [usage, subscription, resetCredits] = await Promise.all([
      call("https://chatgpt.com/backend-api/wham/usage"),
      account.accountId ? call(`https://chatgpt.com/backend-api/subscriptions?account_id=${encodeURIComponent(account.accountId)}`) : Promise.resolve(skipped),
      call("https://chatgpt.com/backend-api/wham/rate-limit-reset-credits", { Accept: "application/json", "OpenAI-Beta": "codex-1", Originator: "Codex Desktop" }),
    ]);
    const snapshot: QuotaSnapshot = { version: 1, observedAt: usage.observedAt, intervalMs, account, responses: { usage, subscription, resetCredits } };
    const path = join(directory, `${usage.observedAt.replaceAll(":", "-")}-${crypto.randomUUID()}.json`);
    await Bun.write(`${path}.tmp`, JSON.stringify(snapshot, null, 2) + "\n");
    await rename(`${path}.tmp`, path);
    for (const [kind, response] of Object.entries(snapshot.responses)) if (response.error) console.warn(`${account.authIndex} ${kind}: ${response.error}`);
    console.log(`Saved quota snapshot for ${account.authIndex} to ${path}`);
    snapshots.push(snapshot);
  }
  console.log(`Checked ${accounts.length} enabled Codex account(s).`);
  return snapshots;
}

if (import.meta.main) {
  const intervalMs = Number(process.env.CPA_QUOTA_INTERVAL_MS ?? 600_000);
  const password = process.env.MANAGEMENT_PASSWORD;
  const base = process.env.CPA_MANAGEMENT_URL ?? new URL("/v8/management", process.env.CPA_USAGE_URL ?? "http://localhost:8317").href;
  const directory = process.env.CPA_QUOTA_DIR ?? "quota";
  const once = process.argv.includes("--once");
  try {
    if (!password) throw new Error("Set MANAGEMENT_PASSWORD in .env before running.");
    if (!Number.isSafeInteger(intervalMs) || intervalMs <= 0) throw new Error("CPA_QUOTA_INTERVAL_MS must be a positive integer.");
    do {
      const started = Date.now();
      try {
        await collectQuotaOnce({ base, password, directory, intervalMs });
        await generateQuotaReport(directory, process.env.CPA_QUOTA_REPORT_DIR ?? "report");
      }
      catch (error) { console.error(error instanceof Error ? error.message : String(error)); if (once) throw new Error("Quota collection failed."); }
      if (!once) { console.log(`Next quota check in ${intervalMs / 60_000} minutes.`); await Bun.sleep(Math.max(1000, intervalMs - (Date.now() - started))); }
    } while (!once);
  } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
}
