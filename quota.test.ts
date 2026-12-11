import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectQuotaOnce, extractQuota, quotaAccounts, type QuotaSnapshot, type QuotaResponse } from "./quota";
import { generateQuotaReport } from "./quota-report";

const observedAt = "2026-12-11T12:00:00.000Z";
const response = (body: unknown, upstream = 200): QuotaResponse => ({ observedAt, statusCode: 200, raw: JSON.stringify({ status_code: upstream, body: JSON.stringify(body) }), error: null });
function snapshot(body: unknown): QuotaSnapshot {
  return { version: 1, observedAt, intervalMs: 600_000, account: { authIndex: "account-one", accountId: "chatgpt-one", name: "Test account", planType: "plus" }, responses: { usage: response(body), subscription: response({}), resetCredits: response({}) } };
}

test("account discovery selects enabled Codex accounts and resolves ID-token account metadata", () => {
  expect(quotaAccounts([
    { auth_index: "one", provider: "codex", name: "Account", id_token: { chatgpt_account_id: "chatgpt-one", plan_type: "plus" }, access_token: "SECRET" },
    { auth_index: "two", provider: "codex", disabled: true },
    { auth_index: "three", provider: "claude" },
  ])).toEqual([{ authIndex: "one", accountId: "chatgpt-one", name: "Account", planType: "plus" }]);
});

test("windows use end minus duration, with 5-hour, weekly, monthly and additional scopes", () => {
  const end = Date.parse("2026-12-18T12:00:00Z") / 1000;
  const points = extractQuota(snapshot({ plan_type: "free", rate_limit: {
    primary_window: { used_percent: "25", limit_window_seconds: 18000, reset_at: end },
    secondary_window: { used_percent: 60, limit_window_seconds: 604800, reset_at: end },
  }, additional_rate_limits: [{ limit_name: "model-x", rate_limit: { primary_window: { used_percent: 17, limit_window_seconds: 2592000, reset_at: end } } }] }));
  expect(points.map(point => point.kind)).toEqual(["5-hour", "weekly", "monthly"]);
  expect(points[0]).toMatchObject({ remainingPercent: 75, planType: "free" });
  expect(points[1].startAt).toBe("2026-12-11T12:00:00.000Z");
  expect(points[2].scope).toBe("additional:model-x");
  for (const point of points) expect(Date.parse(point.endAt) - Date.parse(point.startAt)).toBe(point.durationSeconds * 1000);
});

test("missing quota is unknown, relative resets use observation time, upstream errors are excluded", () => {
  const sample = snapshot({ rateLimit: { primaryWindow: { limitWindowSeconds: 18000, resetAfterSeconds: 60 } } });
  expect(extractQuota(sample)[0]).toMatchObject({ remainingPercent: null, endAt: "2026-12-11T12:01:00.000Z" });
  sample.responses.usage = response({}, 401);
  expect(extractQuota(sample)).toEqual([]);
});

test("collector proxies GETs with token placeholder, saves partial failures, and report excludes raw secrets", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cpa-quota-test-"));
  const calls: any[] = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    expect(request.headers.get("authorization")).toBe("Bearer test-password");
    if (new URL(request.url).pathname.endsWith("/credentials")) return Response.json({ files: [{ auth_index: "one", provider: "codex", name: '</script><script>alert("test")</script>', id_token: { chatgpt_account_id: "chatgpt-one" }, access_token: "CREDENTIAL_SECRET" }] });
    const body = await request.json(); calls.push(body);
    if (body.url.includes("subscriptions")) return Response.json({ status_code: 503, body: "upstream unavailable" });
    return Response.json({ status_code: 200, header: { "Set-Cookie": ["COOKIE_SECRET"] }, body: JSON.stringify({ email: "PRIVATE_EMAIL", rate_limit: { primary_window: { used_percent: 20, limit_window_seconds: 18000, reset_at: 1800000000 } } }) });
  } });
  try {
    const rawDirectory = join(directory, "raw"), output = join(directory, "report");
    const snapshots = await collectQuotaOnce({ base: `http://127.0.0.1:${server.port}/v8/management`, password: "test-password", directory: rawDirectory, intervalMs: 600_000 });
    expect(snapshots).toHaveLength(1);
    expect(calls).toHaveLength(3);
    for (const call of calls) { expect(call.method).toBe("GET"); expect(call.authIndex).toBe("one"); expect(call.header.Authorization).toBe("Bearer $TOKEN$"); expect(call.header["Chatgpt-Account-Id"]).toBe("chatgpt-one"); }
    expect(snapshots[0].responses.subscription.error).toBe("Upstream HTTP 503");
    expect((await readdir(rawDirectory)).every(file => file.endsWith(".json"))).toBe(true);
    await Bun.write(join(rawDirectory, "broken.json"), "{");
    const report = await generateQuotaReport(rawDirectory, output);
    expect(report.points).toHaveLength(1);
    expect(report.warnings).toHaveLength(2);
    const html = await Bun.file(join(output,"quota.html")).text();
    const embedded = html.match(/<script id="quota-data" type="application\/json">([\s\S]*?)<\/script>/)![1];
    expect(JSON.parse(embedded).points[0].remainingPercent).toBe(80);
    expect(html).not.toContain('</script><script>alert("test")</script>');
    for (const secret of ["CREDENTIAL_SECRET", "COOKIE_SECRET", "PRIVATE_EMAIL", "test-password", "$TOKEN$"]) expect(html).not.toContain(secret);
  } finally { server.stop(true); await rm(directory, { recursive: true, force: true }); }
});

test("quota history retains early resets and delayed starts as distinct windows", () => {
  const end = Date.parse(observedAt) + 604800000;
  const points = [end, end + 3 * 86400000, end + 12 * 86400000].map(reset => extractQuota(snapshot({ rate_limit: { primary_window: { used_percent: 50, limit_window_seconds: 604800, reset_at: reset } } }))[0]);
  expect(Date.parse(points[1].startAt)).toBeLessThan(Date.parse(points[0].endAt));
  expect(Date.parse(points[2].startAt)).toBeGreaterThan(Date.parse(points[1].endAt));
  expect(new Set(points.map(point => point.endAt)).size).toBe(3);
});

test("continuous quota polling recovers from discovery outages and rebuilds the report", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cpa-quota-loop-"));
  let credentialsCalls = 0;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (new URL(request.url).pathname.endsWith("/credentials")) {
      credentialsCalls++;
      if (credentialsCalls === 1) return new Response("Unavailable", { status: 503 });
      return Response.json({ files: [{ auth_index: "one", provider: "codex" }] });
    }
    return Response.json({ status_code: 200, body: JSON.stringify({ rate_limit: { primary_window: { used_percent: 5, limit_window_seconds: 18000, reset_at: 1800000000 } } }) });
  } });
  const child = Bun.spawn(["bun", "run", "quota.ts"], {
    cwd: import.meta.dir, stdout: "ignore", stderr: "ignore",
    env: { ...process.env, MANAGEMENT_PASSWORD: "test-password", CPA_MANAGEMENT_URL: `http://127.0.0.1:${server.port}/v8/management`, CPA_QUOTA_DIR: join(directory,"raw"), CPA_QUOTA_REPORT_DIR: join(directory,"report"), CPA_QUOTA_INTERVAL_MS: "40", HTTP_PROXY: "", HTTPS_PROXY: "", ALL_PROXY: "", http_proxy: "", https_proxy: "", all_proxy: "", NO_PROXY: "*" },
  });
  try {
    const deadline = Date.now() + 5000;
    while (credentialsCalls < 3 || !(await Bun.file(join(directory,"report","quota.html")).exists())) {
      if (Date.now() > deadline) throw new Error("Quota polling did not recover");
      await Bun.sleep(10);
    }
    expect(child.exitCode).toBeNull();
    const data = await Bun.file(join(directory,"report","quota.json")).json();
    expect(data.points.length).toBeGreaterThanOrEqual(1);
    expect(data.points[0].remainingPercent).toBe(95);
  } finally { child.kill(); await child.exited; server.stop(true); await rm(directory,{recursive:true,force:true}); }
});

test("chart breaks missed polls and delayed starts while retaining normal, continuous, and early-reset segments", async () => {
  // Execute the report's actual rendering script with an in-memory DOM.
  const { Script } = await import("node:vm");
  const html = await Bun.file(new URL("./quota-report.html", import.meta.url)).text();
  const script = html.match(/<script>\s*([\s\S]*?)<\/script>/)![1];
  class Element {
    children: Element[] = []; attributes: Record<string,string> = {}; style = {}; dataset = {};
    textContent = ""; value = "";
    append(...children: Element[]) { this.children.push(...children); }
    replaceChildren(...children: Element[]) { this.children = children; }
    setAttribute(key: string, value: string) { this.attributes[key] = value; }
  }
  const initial = extractQuota(snapshot({ rate_limit: { primary_window: { used_percent: 50, limit_window_seconds: 18000, reset_at: Date.parse("2026-12-11T12:05:00Z") } } }))[0];
  function greenSegments(next: typeof initial) {
    const elements = new Map<string,Element>();
    const get = (id: string) => { if (!elements.has(id)) elements.set(id,new Element()); return elements.get(id)!; };
    get("quota-data").textContent = JSON.stringify({ version: 1, points: [initial,next] });
    const created: Element[] = [];
    new Script(script).runInNewContext({
      document: { getElementById: get, documentElement: new Element(), createElement: () => new Element(), createElementNS: () => { const element=new Element(); created.push(element); return element; } },
      matchMedia: () => ({ matches: false }),
    });
    expect(get("message").textContent).toBe("");
    return created.filter(element => element.attributes.stroke === "var(--chart-1)").length;
  }
  expect(greenSegments({ ...initial, observedAt: "2026-12-11T12:10:00Z" })).toBe(1);
  expect(greenSegments({ ...initial, observedAt: "2026-12-11T12:13:00Z" })).toBe(1);
  expect(greenSegments({ ...initial, observedAt: "2026-12-11T12:20:00Z" })).toBe(0);
  expect(greenSegments({ ...initial, observedAt: "2026-12-11T12:10:00Z", startAt: "2026-12-11T12:06:00Z", endAt: "2026-12-11T17:06:00Z" })).toBe(0);
  expect(greenSegments({ ...initial, observedAt: "2026-12-11T12:10:00Z", startAt: initial.endAt, endAt: "2026-12-11T17:05:00Z" })).toBe(1);
  expect(greenSegments({ ...initial, observedAt: "2026-12-11T12:10:00Z", startAt: "2026-12-11T11:55:00Z", endAt: "2026-12-11T16:55:00Z" })).toBe(1);
});

test("quota report CLI honors its output directory environment variable and positional override", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cpa-quota-report-cli-"));
  try {
    const input=join(directory,"raw"), configured=join(directory,"configured"), override=join(directory,"override");
    await Bun.write(join(input,"one.json"),JSON.stringify(snapshot({ rate_limit: { primary_window: { used_percent: 10, limit_window_seconds: 18000, reset_at: 1800000000 } } })));
    for (const args of [[],[input,override]]) {
      const child = Bun.spawn(["bun","run",join(import.meta.dir,"quota-report.ts"),...args], { cwd:directory, env:{...process.env,CPA_QUOTA_DIR:input,CPA_QUOTA_REPORT_DIR:configured}, stdout:"ignore",stderr:"pipe" });
      expect(await child.exited).toBe(0);
      expect(await Bun.file(join(args.length?override:configured,"quota.html")).exists()).toBe(true);
    }
  } finally { await rm(directory,{recursive:true,force:true}); }
});
