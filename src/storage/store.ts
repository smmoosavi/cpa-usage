import { Database } from "bun:sqlite";
import { constants } from "node:fs";
import { copyFile, mkdir, readFile, readdir, rename } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { extract, type Usage } from "../models/usage";
import { extractQuota, type QuotaPoint, type QuotaSnapshot } from "../models/quota";

export type UsageFilter = { from?: string; to?: string; model?: string; provider?: string; status?: string; search?: string };
export type QuotaFilter = { from?: string; to?: string; account?: string; kind?: string; scope?: string };
const tokenFields = ["input", "output", "total", "cached", "cacheWrite", "uncached", "unclassified", "reasoning"] as const;
const digest = (raw: string) => new Bun.CryptoHasher("sha256").update(raw).digest("hex");
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const iso = (value?: string) => value ? new Date(value).toISOString() : undefined;

export class Store {
  readonly db: Database;
  warnings: string[] = [];
  constructor(readonly directory: string) {
    this.db = new Database(join(directory, "index.sqlite"), { create: true, strict: true });
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS sources (kind TEXT NOT NULL, name TEXT NOT NULL, digest TEXT NOT NULL, PRIMARY KEY(kind,name));
      CREATE TABLE IF NOT EXISTS usage (
        id INTEGER PRIMARY KEY, source TEXT NOT NULL, timestamp TEXT, model TEXT NOT NULL, provider TEXT NOT NULL,
        failed INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS usage_time ON usage(timestamp);
      CREATE INDEX IF NOT EXISTS usage_model ON usage(model);
      CREATE INDEX IF NOT EXISTS usage_provider ON usage(provider);
      CREATE TABLE IF NOT EXISTS quota (
        id INTEGER PRIMARY KEY, source TEXT NOT NULL, observed_at TEXT NOT NULL, auth_index TEXT NOT NULL,
        kind TEXT NOT NULL, scope TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS quota_time ON quota(observed_at);
      CREATE INDEX IF NOT EXISTS quota_account ON quota(auth_index,kind,scope);
    `);
  }
  static async open(directory: string) {
    await mkdir(directory, { recursive: true });
    const store = new Store(resolve(directory));
    await Promise.all(["usage", "quota"].map(kind => mkdir(join(store.directory, kind), { recursive: true })));
    return store;
  }
  close() { this.db.close(); }

  // Copy old raw history into the new layout without deleting or overwriting it.
  async importLegacy(legacy: { usage?: string[]; quota?: string[] }) {
    for (const kind of ["usage", "quota"] as const) for (const directory of legacy[kind] ?? []) {
      if (resolve(directory) === join(this.directory, kind)) continue;
      for (const name of await this.jsonFiles(directory)) {
        const source = join(directory, name);
        let destination = join(this.directory, kind, name);
        try {
          await copyFile(source, destination, constants.COPYFILE_EXCL);
        } catch (error: any) {
          if (error.code !== "EEXIST") { this.warnings.push(`Could not import ${kind}/${name}`); continue; }
          const [original, existing] = await Promise.all([readFile(source, "utf8"), readFile(destination, "utf8")]);
          if (original === existing) continue;
          destination = join(this.directory, kind, `${basename(name, ".json")}-${digest(original).slice(0, 16)}.json`);
          try { await copyFile(source, destination, constants.COPYFILE_EXCL); }
          catch (error: any) { if (error.code !== "EEXIST") this.warnings.push(`Could not import ${kind}/${name}`); }
        }
      }
    }
  }
  private async jsonFiles(directory: string) {
    try { return (await readdir(directory, { withFileTypes: true })).filter(entry => entry.isFile() && entry.name.endsWith(".json")).map(entry => entry.name).sort(); }
    catch (error: any) { if (error.code === "ENOENT") return []; throw error; }
  }
  async sync() {
    this.warnings = [];
    for (const kind of ["usage", "quota"] as const) for (const name of await this.jsonFiles(join(this.directory, kind))) {
      try { await this.indexFile(kind, name); }
      catch { this.warnings.push(`${kind}/${name}: could not index raw data; will retry`); }
    }
  }
  async indexFile(kind: "usage" | "quota", name: string) {
    const raw = await readFile(join(this.directory, kind, name), "utf8");
    const hash = digest(raw);
    const previous = this.db.query("SELECT digest FROM sources WHERE kind=? AND name=?").get(kind, name) as { digest: string } | null;
    if (previous?.digest === hash) return;
    let parsed:unknown;
    try { parsed=JSON.parse(raw); } catch { throw new Error("Invalid raw JSON; source preserved on disk"); }
    let rows: Usage[] | QuotaPoint[];
    if (kind === "usage") {
      if (!Array.isArray(parsed)) throw new Error("Expected a usage array");
      rows = parsed.filter(isObject).map(extract);
    } else {
      if (!isObject(parsed) || parsed.version !== 1 || !isObject(parsed.account) || typeof parsed.account.authIndex !== "string") throw new Error("Invalid quota snapshot");
      rows = extractQuota(parsed as QuotaSnapshot);
    }
    this.db.transaction(() => {
      this.db.query(`DELETE FROM ${kind} WHERE source=?`).run(name);
      if (kind === "usage") {
        const insert = this.db.query("INSERT INTO usage(source,timestamp,model,provider,failed,data) VALUES(?,?,?,?,?,?)");
        for (const row of rows as Usage[]) insert.run(name, row.timestamp, row.model, row.provider, Number(row.failed), JSON.stringify(row));
      } else {
        const insert = this.db.query("INSERT INTO quota(source,observed_at,auth_index,kind,scope,data) VALUES(?,?,?,?,?,?)");
        for (const row of rows as QuotaPoint[]) insert.run(name, row.observedAt, row.authIndex, row.kind, row.scope, JSON.stringify(row));
      }
      this.db.query("INSERT INTO sources(kind,name,digest) VALUES(?,?,?) ON CONFLICT(kind,name) DO UPDATE SET digest=excluded.digest").run(kind, name, hash);
    })();
  }
  async save(kind: "usage" | "quota", raw: string) {
    const name = `${new Date().toISOString().replaceAll(":", "-")}-${crypto.randomUUID()}.json`;
    const path = join(this.directory, kind, name);
    await Bun.write(`${path}.tmp`, raw);
    await rename(`${path}.tmp`, path);
    await this.indexFile(kind, name);
    return name;
  }
  private usageWhere(filter: UsageFilter) {
    const clauses: string[] = [], params: string[] = [];
    for (const [field, operator, value] of [["timestamp", ">=", iso(filter.from)], ["timestamp", "<", iso(filter.to)], ["model", "=", filter.model], ["provider", "=", filter.provider]] as const) {
      if (value) { clauses.push(`${field} ${operator} ?`); params.push(value); }
    }
    if (filter.status) { clauses.push("failed=?"); params.push(filter.status === "failed" ? "1" : "0"); }
    if (filter.search) { clauses.push("(instr(lower(model),lower(?))>0 OR instr(lower(provider),lower(?))>0)"); params.push(filter.search, filter.search); }
    return { sql: clauses.length ? `WHERE ${clauses.join(" AND ")}` : "", params };
  }
  summary(filter: UsageFilter = {}) {
    const { sql, params } = this.usageWhere(filter);
    const sums = `COUNT(*) AS requests, COALESCE(SUM(failed),0) AS failures, ${tokenFields.map(key => `COALESCE(SUM(json_extract(data,'$.${key}')),0) AS ${key}`).join(",")}, AVG(json_extract(data,'$.latency')) AS averageLatencyMs, AVG(json_extract(data,'$.ttft')) AS averageTtftMs`;
    const totals = this.db.query(`SELECT ${sums} FROM usage ${sql}`).get(...params);
    const group = (expression: string) => Object.fromEntries((this.db.query(`SELECT ${expression} AS name,${sums} FROM usage ${sql} GROUP BY name ORDER BY name`).all(...params) as Record<string, any>[]).map(({ name, ...values }) => [name, values]));
    return { totals, byDay: group("COALESCE(substr(timestamp,1,10),'Unknown')"), byHour: group("CASE WHEN timestamp IS NULL THEN 'Unknown' ELSE substr(timestamp,1,13)||':00:00Z' END"), byModel: group("model"), byProvider: group("provider") };
  }
  requests(filter: UsageFilter = {}, limit = 50, offset = 0) {
    const { sql, params } = this.usageWhere(filter);
    const count = this.db.query(`SELECT COUNT(*) AS count FROM usage ${sql}`).get(...params) as { count: number };
    const rows = this.db.query(`SELECT id,data FROM usage ${sql} ORDER BY timestamp DESC,id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset) as { id: number; data: string }[];
    return { total: count.count, rows: rows.map(row => ({ id: row.id, ...JSON.parse(row.data) })) };
  }
  usageChoices() {
    const values = (column: string) => (this.db.query(`SELECT DISTINCT ${column} AS value FROM usage ORDER BY ${column}`).all() as { value: string }[]).map(row => row.value);
    return { models: values("model"), providers: values("provider") };
  }
  quotaHistory(filter: QuotaFilter = {}) {
    const clauses: string[] = [], params: string[] = [];
    for (const [field, operator, value] of [["observed_at", ">=", iso(filter.from)], ["observed_at", "<", iso(filter.to)], ["auth_index", "=", filter.account], ["kind", "=", filter.kind], ["scope", "=", filter.scope]] as const) {
      if (value) { clauses.push(`${field} ${operator} ?`); params.push(value); }
    }
    return (this.db.query(`SELECT data FROM quota ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""} ORDER BY observed_at,id`).all(...params) as { data: string }[]).map(row => JSON.parse(row.data) as QuotaPoint);
  }
}
