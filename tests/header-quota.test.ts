import {expect,test} from "bun:test";
import {mkdtemp,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {extractHeaderQuota,extractQuota,type QuotaSnapshot} from "../src/models/quota";
import {Store} from "../src/storage/store";
import {loadConfig} from "../src/config";
import {startServer} from "../src/server";
const timestamp="2026-12-11T12:00:00.000Z";
function record(time=timestamp){return {timestamp:time,auth_index:"one",provider:"codex",source:"old-account-label",response_headers:{
  "X-Codex-Primary-Window-Minutes":["300"],"X-Codex-Primary-Used-Percent":["25"],"X-Codex-Primary-Reset-At":["1797584431"],"X-Codex-Primary-Reset-After-Seconds":["1"],
  "X-Codex-Secondary-Window-Minutes":["10080"],"X-Codex-Secondary-Used-Percent":["10"],"X-Codex-Secondary-Reset-At":["1797584431"],"Set-Cookie":["COOKIE_SECRET"],
},api_key:"API_SECRET"};}
const snapshot:QuotaSnapshot={version:1,observedAt:timestamp,intervalMs:600000,account:{authIndex:"one",accountId:null,name:"Current account label",planType:"plus"},responses:{usage:{observedAt:timestamp,statusCode:200,error:null,raw:JSON.stringify({status_code:200,body:{rate_limit:{primary_window:{used_percent:30,limit_window_seconds:18000,reset_at:1797584431}}}})},subscription:{observedAt:timestamp,statusCode:null,raw:null,error:null},resetCredits:{observedAt:timestamp,statusCode:null,raw:null,error:null}}};
async function temporary(run:(root:string)=>Promise<void>){const root=await mkdtemp(join(tmpdir(),"cpa-headers-"));try{await run(root);}finally{await rm(root,{recursive:true,force:true});}}

test("queue quota headers produce source-tagged 5-hour and weekly points using explicit reset times",()=>{
  const points=extractHeaderQuota(record());
  expect(points.map(point=>point.kind)).toEqual(["5-hour","weekly"]);
  expect(points[1]).toMatchObject({source:"response-header",authIndex:"one",observedAt:timestamp,remainingPercent:90,usedPercent:10,endAt:"2026-12-18T09:00:31.000Z",startAt:"2026-12-11T09:00:31.000Z"});
  expect(extractQuota(snapshot)[0].source).toBe("quota-api");
  expect(JSON.stringify(points)).not.toContain("COOKIE_SECRET");expect(JSON.stringify(points)).not.toContain("API_SECRET");
});
test("case-insensitive scalar headers and relative resets work; missing/invalid windows never become zero usage",()=>{
  const raw={timestamp,auth_index:"one",response_headers:{"x-codex-primary-window-minutes":43200,"x-codex-primary-used-percent":"0","x-codex-primary-reset-after-seconds":"60"}};
  expect(extractHeaderQuota(raw)[0]).toMatchObject({kind:"monthly",remainingPercent:100,endAt:"2026-12-11T12:01:00.000Z"});
  for(const headers of [{},{"x-codex-primary-window-minutes":300,"x-codex-primary-reset-after-seconds":60},{...raw.response_headers,"x-codex-primary-used-percent":"invalid"},{...raw.response_headers,"x-codex-primary-used-percent":101},{...raw.response_headers,"x-codex-primary-window-minutes":0}])expect(extractHeaderQuota({...raw,response_headers:headers})).toEqual([]);
  expect(extractHeaderQuota({...raw,timestamp:"invalid"})).toEqual([]);expect(extractHeaderQuota({...raw,auth_index:""})).toEqual([]);
});
test("old indexes automatically backfill headers, merge API points, and remain idempotent on restart",async()=>temporary(async root=>{
  let store=await Store.open(root);const usage=JSON.stringify([record()]),quota=JSON.stringify(snapshot),name="shared.json";
  await Bun.write(join(root,"usage",name),usage);await Bun.write(join(root,"quota",name),quota);
  // Simulate the old digest and source format, which had no header-derived rows.
  for(const [kind,raw]of [["usage",usage],["quota",quota]])store.db.query("INSERT INTO sources(kind,name,digest) VALUES(?,?,?)").run(kind,name,new Bun.CryptoHasher("sha256").update(raw).digest("hex"));
  const old=extractQuota(snapshot)[0];delete (old as any).source;
  store.db.query("INSERT INTO quota(source,observed_at,auth_index,kind,scope,data) VALUES(?,?,?,?,?,?)").run(name,old.observedAt,old.authIndex,old.kind,old.scope,JSON.stringify(old));
  try{
    await store.sync();await store.sync();
    const points=store.quotaHistory();expect(points).toHaveLength(3);expect(points.filter(point=>point.source==="response-header")).toHaveLength(2);
    expect(points.every(point=>point.accountName==="Current account label")).toBe(true);
    expect(points.every(point=>point.planType==="plus")).toBe(true);expect(store.requests().total).toBe(1);
    expect(await Bun.file(join(root,"usage",name)).text()).toBe(usage);
    expect(await Bun.file(join(root,"quota",name)).text()).toBe(quota);
    store.close();store=await Store.open(root);await store.sync();expect(store.quotaHistory()).toHaveLength(3);
    await Bun.write(join(root,"usage",name),JSON.stringify([{...record(),response_headers:{}}]));await store.sync();
    expect(store.quotaHistory()).toHaveLength(1);expect(store.quotaHistory()[0].source).toBe("quota-api");
    await store.save("usage",JSON.stringify([record()]));expect(store.quotaHistory()).toHaveLength(3);
  }finally{store.close();}
}));
test("fresh headers keep quota data current during an API outage without hiding API failure",async()=>temporary(async root=>{
  const endpoint=Bun.serve({hostname:"127.0.0.1",port:0,fetch(){return new Response("Unavailable",{status:503});}});
  const app=await startServer({...loadConfig({PRICING:"false"},root),port:0,password:"test",managementUrl:endpoint.url.href.replace(/\/$/,""),retryDelayMs:1},{},false);
  try{
    await app.store.save("usage",JSON.stringify([record(new Date().toISOString())]));await app.collectors.runQuota();
    const status=await(await fetch(new URL("/api/status",app.server.url))).json();
    expect(status.quota.stale).toBe(false);expect(status.quota.lastObservedAt).not.toBeNull();
    expect(status.quota.lastSuccess).toBeNull();expect(status.quota.lastError).toContain("503");
    const history=await(await fetch(new URL("/api/quota/history",app.server.url))).json();expect(history.points).toHaveLength(2);expect(history.points[0].source).toBe("response-header");
    expect(JSON.stringify(history)).not.toContain("COOKIE_SECRET");
  }finally{await app.close();endpoint.stop(true);}
}));

test("rounded countdowns stay in one window and explicit boundaries anchor inferred observations",async()=>{
  const {windowsFor}=await import("../src/web/quota-chart");
  const relative=(time:string,after:string)=>extractHeaderQuota({timestamp:time,auth_index:"one",response_headers:{"x-codex-primary-window-minutes":"300","x-codex-primary-used-percent":"10","x-codex-primary-reset-after-seconds":after}})[0];
  const first=relative("2026-12-11T12:00:00.100Z","60"),second=relative("2026-12-11T12:00:01.800Z","59");
  expect(first.resetEstimated).toBe(true);expect(windowsFor([first,second])).toHaveLength(1);
  const explicit={...first,resetEstimated:false,endAt:"2026-12-11T12:01:00.500Z",startAt:"2026-12-11T07:01:00.500Z",observedAt:"2026-12-11T12:00:01.000Z"};
  const windows=windowsFor([first,second,explicit]);expect(windows).toHaveLength(1);expect(windows[0].end).toBe(Date.parse(explicit.endAt));
  expect(windows[0].points.map((point:any)=>point.observedAt)).toEqual([first.observedAt,explicit.observedAt,second.observedAt]);
  expect(windowsFor([explicit,{...explicit,endAt:second.endAt}])).toHaveLength(1);
  expect(windowsFor([explicit,{...explicit,endAt:"2026-12-11T12:02:00.500Z"}])).toHaveLength(2);
});
test("failed API usage snapshots still refresh header account metadata independently of quota windows",async()=>temporary(async root=>{
  const store=await Store.open(root);
  try{
    await store.save("quota",JSON.stringify(snapshot));await store.save("usage",JSON.stringify([record()]));
    const latest={...snapshot,observedAt:"2026-12-12T12:00:00.000Z",account:{...snapshot.account,name:"Renamed account",planType:"free"},responses:{...snapshot.responses,usage:{...snapshot.responses.usage,statusCode:503,error:"Unavailable",raw:null}}};
    await store.save("quota",JSON.stringify(latest));
    const points=store.quotaHistory({from:timestamp,to:"2026-12-11T13:00:00Z"});
    expect(points.filter(point=>point.source==="response-header")).toHaveLength(2);
    expect(points.every(point=>point.accountName==="Renamed account")).toBe(true);
    expect(points.filter(point=>point.source==="response-header").every(point=>point.planType==="free")).toBe(true);
    await store.sync();expect(store.quotaHistory()).toHaveLength(3);
  }finally{store.close();}
}));

test("account names and last known API plans update independently without overriding header plans",async()=>temporary(async root=>{
  const store=await Store.open(root);
  try{
    await store.save("quota",JSON.stringify(snapshot));await store.save("usage",JSON.stringify([record()]));
    const failed={...snapshot,observedAt:"2026-12-12T12:00:00.000Z",account:{...snapshot.account,name:"Renamed, plan unknown",planType:null},responses:{...snapshot.responses,usage:{...snapshot.responses.usage,statusCode:503,error:"Unavailable",raw:null}}};
    await store.save("quota",JSON.stringify(failed));
    let headers=store.quotaHistory().filter(point=>point.source==="response-header");
    expect(headers.every(point=>point.accountName==="Renamed, plan unknown"&&point.planType==="plus")).toBe(true);
    await store.save("usage",JSON.stringify([{...record("2026-12-12T12:10:00Z"),response_headers:{...record().response_headers,"X-Codex-Plan-Type":["pro"]}}]));
    headers=store.quotaHistory().filter(point=>point.source==="response-header");
    expect(headers.map(point=>point.planType)).toEqual(["plus","plus","pro","pro"]);
    await store.sync();expect(store.quotaHistory().filter(point=>point.source==="response-header").map(point=>point.planType)).toEqual(["plus","plus","pro","pro"]);
  }finally{store.close();}
}));
