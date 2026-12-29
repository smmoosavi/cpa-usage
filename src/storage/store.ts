import { Database } from "bun:sqlite";
import { constants } from "node:fs";
import { copyFile, mkdir, readFile, readdir, rename } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { extract, type Usage } from "../models/usage";
import type { Pricing } from "../pricing/catalog";
import { quotaFailure } from "../models/failure";
import { extractQuota, extractHeaderQuota, type QuotaPoint, type QuotaSnapshot } from "../models/quota";

export type UsageFilter = { from?: string; to?: string; account?: string; model?: string; provider?: string; status?: string; search?: string };
export type QuotaFilter = { from?: string; to?: string; account?: string; kind?: string; scope?: string };
const tokenFields = ["input", "output", "total", "cached", "cacheWrite", "uncached", "unclassified", "reasoning"] as const;
const digest = (raw: string) => new Bun.CryptoHasher("sha256").update(raw).digest("hex");
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const iso = (value?: string) => value ? new Date(value).toISOString() : undefined;

type SessionBounds={first:number;last:number;row?:number};

export class Store {
  private sessionLayout?:{timeZone:string;bounds:Map<string,SessionBounds>};
  readonly db: Database;
  warnings: string[] = [];
  pricing?: Pricing;
  constructor(readonly directory: string) {
    this.db = new Database(join(directory, "index.sqlite"), { create: true, strict: true });
    // Group local hours by their actual start instant to keep repeated DST hours distinct.
    this.db.function("calendar_day",(time:string,zone:string)=>
      Temporal.Instant.from(time).toZonedDateTimeISO(zone).toPlainDate().toString());
    this.db.function("calendar_hour",(time:string,zone:string)=>
      Temporal.Instant.from(time).toZonedDateTimeISO(zone).round({smallestUnit:"hour",roundingMode:"floor"}).toInstant().toString());
    this.db.function("estimate_cost", (data:string)=>JSON.stringify(this.estimate(JSON.parse(data))));
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS sources (kind TEXT NOT NULL, name TEXT NOT NULL, digest TEXT NOT NULL, PRIMARY KEY(kind,name));
      CREATE TABLE IF NOT EXISTS usage (
        id INTEGER PRIMARY KEY, source TEXT NOT NULL, timestamp TEXT, model TEXT NOT NULL, provider TEXT NOT NULL,
        failed INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS usage_time ON usage(timestamp);
      CREATE INDEX IF NOT EXISTS usage_session_time ON usage(json_extract(data,'$.sessionId'),timestamp)
        WHERE timestamp IS NOT NULL;
      CREATE INDEX IF NOT EXISTS usage_model ON usage(model);
      CREATE INDEX IF NOT EXISTS usage_provider ON usage(provider);
      CREATE TABLE IF NOT EXISTS auth_events (
        source TEXT NOT NULL, observed_at TEXT NOT NULL, account TEXT, operation TEXT NOT NULL,
        status INTEGER NOT NULL, code TEXT);
      CREATE INDEX IF NOT EXISTS auth_source ON auth_events(source);
      CREATE INDEX IF NOT EXISTS auth_time ON auth_events(observed_at DESC);
      CREATE TABLE IF NOT EXISTS quota (
        id INTEGER PRIMARY KEY, source TEXT NOT NULL, observed_at TEXT NOT NULL, auth_index TEXT NOT NULL,
        kind TEXT NOT NULL, scope TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS quota_time ON quota(observed_at);
      CREATE INDEX IF NOT EXISTS quota_account ON quota(auth_index,kind,scope);
      CREATE TABLE IF NOT EXISTS quota_metadata (
        source TEXT PRIMARY KEY, auth_index TEXT NOT NULL, observed_at TEXT NOT NULL,
        account_name TEXT NOT NULL, plan_type TEXT);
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
    // Changing the normalized format transparently reindexes existing raw files.
    const hash = digest((kind==="usage"?"sessions-v5\0":"header-quota-v3\0")+raw);
    const previous = this.db.query("SELECT digest FROM sources WHERE kind=? AND name=?").get(kind, name) as { digest: string } | null;
    if (previous?.digest === hash) return;
    let parsed:unknown;
    try { parsed=JSON.parse(raw); } catch { throw new Error("Invalid raw JSON; source preserved on disk"); }
    let rows: Usage[] = [], points: QuotaPoint[];
    let metadata:{authIndex:string;observedAt:string;name:string;planType:string|null}|undefined;
    if (kind === "usage") {
      if (!Array.isArray(parsed)) throw new Error("Expected a usage array");
      const records=parsed.filter(isObject);
      rows = records.map(extract);
      points = records.flatMap(extractHeaderQuota);
    } else {
      if (!isObject(parsed) || parsed.version !== 1 || !isObject(parsed.account) || typeof parsed.account.authIndex !== "string") throw new Error("Invalid quota snapshot");
      points = extractQuota(parsed as QuotaSnapshot);
      const account=parsed.account;
      metadata={authIndex:account.authIndex,observedAt:new Date(parsed.observedAt??(parsed as QuotaSnapshot).responses.usage.observedAt).toISOString(),name:typeof account.name==="string"?account.name:account.authIndex,planType:points[0]?.planType??(typeof account.planType==="string"?account.planType:null)};
    }
    this.db.transaction(() => {
      const quotaSource=`${kind}/${name}`;
      this.db.query("DELETE FROM auth_events WHERE source=?").run(quotaSource);
      const record = (at:string, account:string|null, operation:string, status:number, code:string|null) => {
        if(status===401 || status===403)
          this.db.query("INSERT INTO auth_events VALUES(?,?,?,?,?,?)").run(quotaSource,at,account,operation,status,code);
      };
      if(kind==="usage"){
        for(const row of rows) if(row.timestamp && row.statusCode)
          record(row.timestamp,row.authIndex??null,"Request",row.statusCode,row.errorCode??null);
      }else{
        const groups = new Map<string,string[]>();
        for(const [endpoint,response] of Object.entries((parsed as QuotaSnapshot).responses)){
          if(!response)continue;
          const error=quotaFailure(response);
          if(!error)continue;
          const key=JSON.stringify(error);
          if(!groups.has(key))groups.set(key,[]);
          groups.get(key)!.push(endpoint);
        }
        for(const [key,endpoints] of groups){
          const {statusCode,errorCode}=JSON.parse(key);
          record(metadata!.observedAt,metadata!.authIndex,"Quota · "+endpoints.join(", "),statusCode,errorCode);
        }
      }
      this.db.query("DELETE FROM quota WHERE source=?").run(quotaSource);
      if (kind === "usage") {
        this.db.query("DELETE FROM usage WHERE source=?").run(name);
        const insert = this.db.query("INSERT INTO usage(source,timestamp,model,provider,failed,data) VALUES(?,?,?,?,?,?)");
        for (const row of rows) insert.run(name, row.timestamp, row.model, row.provider, Number(row.failed), JSON.stringify(row));
      } else {
        // Remove rows written by the previous index format, without touching raw data.
        this.db.query("DELETE FROM quota WHERE source=?").run(name);
        this.db.query("INSERT INTO quota_metadata(source,auth_index,observed_at,account_name,plan_type) VALUES(?,?,?,?,?) ON CONFLICT(source) DO UPDATE SET auth_index=excluded.auth_index,observed_at=excluded.observed_at,account_name=excluded.account_name,plan_type=excluded.plan_type").run(name,metadata!.authIndex,metadata!.observedAt,metadata!.name,metadata!.planType);
      }
      const insert = this.db.query("INSERT INTO quota(source,observed_at,auth_index,kind,scope,data) VALUES(?,?,?,?,?,?)");
      for (const row of points) insert.run(quotaSource, row.observedAt, row.authIndex, row.kind, row.scope, JSON.stringify(row));
      this.db.query("INSERT INTO sources(kind,name,digest) VALUES(?,?,?) ON CONFLICT(kind,name) DO UPDATE SET digest=excluded.digest").run(kind, name, hash);
    })();
    if(kind==="usage")this.sessionLayout=undefined;
  }
  async save(kind: "usage" | "quota", raw: string) {
    const name = `${new Date().toISOString().replaceAll(":", "-")}-${crypto.randomUUID()}.json`;
    const path = join(this.directory, kind, name);
    await Bun.write(`${path}.tmp`, raw);
    await rename(`${path}.tmp`, path);
    await this.indexFile(kind, name);
    return name;
  }
  authEvents() {
    return this.db.query("SELECT observed_at AS timestamp, account, operation, status, code FROM auth_events ORDER BY observed_at DESC, rowid DESC LIMIT 50").all();
  }
  private usageWhere(filter: UsageFilter) {
    const clauses: string[] = [], params: string[] = [];
    for (const [field, operator, value] of [["timestamp", ">=", iso(filter.from)], ["timestamp", "<", iso(filter.to)], ["model", "=", filter.model], ["provider", "=", filter.provider]] as const) {
      if (value) { clauses.push(`${field} ${operator} ?`); params.push(value); }
    }
    if (filter.status) { clauses.push("failed=?"); params.push(filter.status === "failed" ? "1" : "0"); }
    if (filter.account) { clauses.push("json_extract(data,'$.authIndex')=?"); params.push(filter.account); }
    if (filter.search) { clauses.push("(instr(lower(model),lower(?))>0 OR instr(lower(provider),lower(?))>0)"); params.push(filter.search, filter.search); }
    return { sql: clauses.length ? `WHERE ${clauses.join(" AND ")}` : "", params };
  }
  summary(filter: UsageFilter = {},timeZone="UTC") {
    const { sql, params } = this.usageWhere(filter);
    const sums = `COUNT(*) AS requests, COALESCE(SUM(failed),0) AS failures, ${tokenFields.map(key => `COALESCE(SUM(json_extract(data,'$.${key}')),0) AS ${key}`).join(",")}, AVG(json_extract(data,'$.latency')) AS averageLatencyMs, AVG(json_extract(data,'$.ttft')) AS averageTtftMs, SUM(json_extract(cost,'$.usd')) AS costUsd, COUNT(json_extract(cost,'$.usd')) AS pricedRequests, COUNT(*)-COUNT(json_extract(cost,'$.usd')) AS unpricedRequests, COALESCE(SUM(CASE WHEN json_extract(cost,'$.usd') IS NOT NULL AND json_extract(cost,'$.basis')='earliest' THEN 1 ELSE 0 END),0) AS assumedPriceRequests`;
    const source=`WITH priced AS MATERIALIZED (SELECT *,estimate_cost(data) AS cost FROM usage ${sql})`;
    const totals = this.db.query(`${source} SELECT ${sums} FROM priced`).get(...params);
    const group = (expression: string,...args:string[]) => Object.fromEntries((this.db.query(`${source} SELECT ${expression} AS name,${sums} FROM priced GROUP BY name ORDER BY name`).all(...params,...args) as Record<string, any>[]).map(({ name, ...values }) => [name, values]));
    const byDay=timeZone==="UTC"?group("COALESCE(substr(timestamp,1,10),'Unknown')"):
      group("CASE WHEN timestamp IS NULL THEN 'Unknown' ELSE calendar_day(timestamp,?) END",timeZone);
    const byHour=timeZone==="UTC"?group("CASE WHEN timestamp IS NULL THEN 'Unknown' ELSE substr(timestamp,1,13)||':00:00Z' END"):
      group("CASE WHEN timestamp IS NULL THEN 'Unknown' ELSE calendar_hour(timestamp,?) END",timeZone);
    return { totals, byDay, byHour, byModel: group("model"), byProvider: group("provider") };
  }
  requests(filter: UsageFilter = {}, limit = 50, offset = 0) {
    const { sql, params } = this.usageWhere(filter);
    const count = this.db.query(`SELECT COUNT(*) AS count FROM usage ${sql}`).get(...params) as { count: number };
    const rows = this.db.query(`SELECT id,data FROM usage ${sql} ORDER BY timestamp DESC,id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset) as { id: number; data: string }[];
    return { total: count.count, rows: rows.map(row => {const data=JSON.parse(row.data);return { id: row.id, ...data, cost:this.estimate(data) };}) };
  }
  private estimate(usage:Usage,includeParts=false){return this.pricing?.estimate(usage,includeParts)??{usd:null,snapshot:null,basis:null,reason:"Cost unavailable"};}
  private sessionBounds(timeZone:string){
    if(this.sessionLayout?.timeZone===timeZone)return this.sessionLayout.bounds;
    // Assign once across history so day navigation and reload order cannot change rows.
    const spans=this.db.query(`SELECT json_extract(data,'$.sessionId') AS session,
      MIN(timestamp) AS first,MAX(timestamp) AS last FROM usage
      WHERE timestamp IS NOT NULL AND json_extract(data,'$.sessionId') IS NOT NULL
      GROUP BY json_extract(data,'$.sessionId') ORDER BY first,session`)
      .all() as {session:string;first:string;last:string}[];
    const date=(iso:string)=>timeZone==="UTC"?iso.slice(0,10):
      Temporal.Instant.from(iso).toZonedDateTimeISO(timeZone).toPlainDate().toString();
    const bounds=new Map<string,SessionBounds>(),occupiedThrough:string[]=[];
    for(const {session,first,last} of spans){
      const span:SessionBounds={first:Date.parse(first),last:Date.parse(last)};
      bounds.set(session,span);
      if(first===last)continue;
      const start=date(first),end=date(last);
      if(start===end)continue;
      // At most one pinned session per row per calendar day. Short sessions
      // can still use the remaining space before or after it in the browser.
      const free=occupiedThrough.findIndex(day=>day<start);
      span.row=free<0?occupiedThrough.length:free;
      occupiedThrough[span.row]=end;
    }
    this.sessionLayout={timeZone,bounds};
    return bounds;
  }
  sessions(day?: string,timeZone="UTC") {
    const latest = this.db.query("SELECT MAX(timestamp) AS time FROM usage").get() as { time: string | null };
    const date=day??Temporal.Instant.from(latest.time??new Date().toISOString()).toZonedDateTimeISO(timeZone).toPlainDate().toString();
    const calendarDay=Temporal.PlainDate.from(date);
    const start=calendarDay.toZonedDateTime(timeZone);
    const end=calendarDay.add({days:1}).toZonedDateTime(timeZone);
    const rows = this.db.query(`SELECT data FROM usage WHERE timestamp>=? AND timestamp<? ORDER BY timestamp,id`)
      .all(new Date(start.epochMilliseconds).toISOString(),new Date(end.epochMilliseconds).toISOString()) as {data:string}[];
    const events = rows.flatMap(({data})=>{
      const usage:Usage=JSON.parse(data);
      const {timestamp,sessionId:id,parentSessionId,failed,model,total:tokens}=usage;
      if(!id||!timestamp)return [];
      return [{time:Date.parse(timestamp),id,parent:parentSessionId??null,failed,model,tokens,costUsd:this.estimate(usage).usd}];
    });
    const bounds:Record<string,SessionBounds>={};
    if(events.length){
      const layout=this.sessionBounds(timeZone);
      for(const {id} of events)bounds[id]=layout.get(id)!;
    }
    return { date, events, bounds, missing:rows.length-events.length };
  }
  usageChoices() {
    const values = (column: string) => (this.db.query(`SELECT DISTINCT ${column} AS value FROM usage ORDER BY ${column}`).all() as { value: string }[]).map(row => row.value);
    return { models: values("model"), providers: values("provider") };
  }
  changeVersion(){
    return JSON.stringify([this.db.query("SELECT total_changes()").get(),this.db.query("PRAGMA data_version").get()]);
  }
  valueCosts(){
    const rows=this.db.query("SELECT id,data FROM usage WHERE timestamp IS NOT NULL AND json_extract(data,'$.authIndex') IS NOT NULL").all() as {id:number;data:string}[];
    return rows.map(({id,data})=>{
      const usage=JSON.parse(data),{usd,basis,parts}=this.estimate(usage,true);
      return {id,authIndex:usage.authIndex,timestamp:usage.timestamp,cost:{usd,basis,parts}};
    });
  }
  quotaHistory(filter: QuotaFilter = {}) {
    return this.quotaRows(filter).map(({id,...point})=>point);
  }
  quotaRows(filter: QuotaFilter = {}) {
    const clauses: string[] = [], params: string[] = [];
    for (const [field, operator, value] of [["observed_at", ">=", iso(filter.from)], ["observed_at", "<", iso(filter.to)], ["auth_index", "=", filter.account], ["kind", "=", filter.kind], ["scope", "=", filter.scope]] as const) {
      if (value) { clauses.push(`${field} ${operator} ?`); params.push(value); }
    }
    const metadata=this.db.query("SELECT auth_index,account_name,known_plan AS plan_type FROM (SELECT *,ROW_NUMBER() OVER (PARTITION BY auth_index ORDER BY observed_at DESC,source DESC) AS position,FIRST_VALUE(plan_type) OVER (PARTITION BY auth_index ORDER BY plan_type IS NULL,observed_at DESC,source DESC) AS known_plan FROM quota_metadata) WHERE position=1").all() as {auth_index:string;account_name:string;plan_type:string|null}[];
    const accounts=new Map(metadata.map(account=>[account.auth_index,account]));
    return (this.db.query(`SELECT id,data FROM quota ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""} ORDER BY observed_at,id`).all(...params) as { id:number; data: string }[]).map(row => {
      const point=JSON.parse(row.data) as QuotaPoint,account=accounts.get(point.authIndex);
      return {...point,id:row.id,accountName:account?.account_name??point.accountName,planType:point.planType??account?.plan_type??null};
    });
  }
  latestQuotaObservations() {
    return new Map((this.db.query("SELECT auth_index,MAX(observed_at) AS observed_at FROM quota GROUP BY auth_index").all() as {auth_index:string;observed_at:string}[]).map(row=>[row.auth_index,row.observed_at]));
  }
}
