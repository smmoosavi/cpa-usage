import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Store } from "../src/storage/store";

async function temporary(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "cpa-storage-"));
  try { await run(root); } finally { await rm(root,{recursive:true,force:true}); }
}
const raw = (timestamp="2026-12-11T23:10:00Z", model="test") => ({ timestamp,model,provider:"codex",tokens:{input_tokens:100,output_tokens:10,cached_tokens:60,cache_creation_tokens:20,total_tokens:110},latency_ms:1000,api_key:"SECRET" });

test("legacy history imports automatically, survives restart, and never duplicates copied sources", async () => temporary(async root => {
  const legacy=join(root,"usage"),data=join(root,"data");
  await Bun.write(join(legacy,"batch.json"),JSON.stringify([raw()]));
  let store=await Store.open(data);
  await store.importLegacy({usage:[legacy]}); await store.sync();
  expect(store.requests().total).toBe(1);
  expect((await readdir(join(data,"usage")))).toEqual(["batch.json"]);
  store.close(); store=await Store.open(data);
  try {
    await store.importLegacy({usage:[legacy]}); await store.sync(); await store.sync();
    expect(store.requests().total).toBe(1);
    expect(JSON.stringify(store.requests())).not.toContain("SECRET");
    expect(await Bun.file(join(legacy,"batch.json")).exists()).toBe(true);
    await Bun.write(join(data,"usage","new.json"),JSON.stringify([raw("2026-12-12T00:10:00Z")]));
    await store.sync();expect(store.requests().total).toBe(2);
    await Bun.write(join(data,"usage","new.json"),JSON.stringify([raw("2026-12-12T00:10:00Z"),raw("2026-12-12T00:20:00Z")]));
    await store.sync();expect(store.requests().total).toBe(3);
  } finally { store.close(); }
}));

test("SQL aggregates preserve disjoint tokens, UTC hours, filters, and pagination", async () => temporary(async root => {
  const store=await Store.open(root);
  try {
    await store.save("usage",JSON.stringify([raw(),raw("2026-12-12T01:10:00+01:00","other")]));
    const summary=store.summary() as any;
    expect(summary.totals).toMatchObject({requests:2,total:220,uncached:40,cached:120,cacheWrite:40,output:20,averageLatencyMs:1000});
    expect(Object.keys(summary.byHour)).toEqual(["2026-12-11T23:00:00Z","2026-12-12T00:00:00Z"]);
    expect((store.summary({from:"2026-12-12T00:00:00.000Z"}).totals as any).requests).toBe(1);
    expect(store.requests({search:"OTHer"},1).rows[0].model).toBe("other");
    expect(store.requests({},1,1).rows[0].model).toBe("test");
    expect(store.requests({model:"' OR 1=1 --"}).total).toBe(0);
  } finally { store.close(); }
}));

test("malformed files remain retryable and atomic quota snapshots rebuild without exposing raw metadata",async()=>temporary(async root=>{
  const store=await Store.open(root);
  try {
    await Bun.write(join(root,"usage","partial.json"),"[");await store.sync();
    expect(store.warnings).toHaveLength(1);
    await Bun.write(join(root,"usage","partial.json"),JSON.stringify([raw()]));await store.sync();
    expect(store.warnings).toHaveLength(0);expect(store.requests().total).toBe(1);
    const observedAt="2026-12-11T12:00:00.000Z";
    await store.save("quota",JSON.stringify({version:1,observedAt,intervalMs:600000,account:{authIndex:"one",name:"Account",planType:"plus"},responses:{usage:{observedAt,statusCode:200,error:null,raw:JSON.stringify({status_code:200,body:{email:"PRIVATE",rate_limit:{primary_window:{used_percent:25,limit_window_seconds:604800,reset_at:Date.parse("2026-12-18T12:00:00Z")/1000}}}})}}}));
    expect(store.quotaHistory()).toHaveLength(1);
    expect(store.quotaHistory()[0]).toMatchObject({remainingPercent:75,startAt:observedAt,kind:"weekly"});
    expect(JSON.stringify(store.quotaHistory())).not.toContain("PRIVATE");
    expect(store.quotaHistory({account:"missing"})).toHaveLength(0);
  } finally {store.close();}
}));

test("mixed legacy batches retain valid entries and equivalent timestamp bounds behave identically",async()=>temporary(async root=>{
  const store=await Store.open(root);
  try {
    await store.save("usage",JSON.stringify([raw("2026-12-11T12:00:00Z"),null,7,[],raw("2026-12-11T13:00:00Z")]));
    expect(store.requests().total).toBe(2);
    expect(store.requests({from:"2026-12-11T12:00:00Z"}).total).toBe(2);
    expect(store.requests({to:"2026-12-11T12:00:00Z"}).total).toBe(0);
    expect(store.requests({from:"2026-12-11T13:00:00+01:00",to:"2026-12-11T13:00:00Z"}).total).toBe(1);
    const observedAt="2026-12-11T12:00:00.000Z";
    await store.save("quota",JSON.stringify({version:1,observedAt,intervalMs:600000,account:{authIndex:"one",name:"Account"},responses:{usage:{observedAt,statusCode:200,raw:JSON.stringify({status_code:200,body:{rate_limit:{primary_window:{used_percent:25,limit_window_seconds:18000,reset_at:1800000000}}}})}}}));
    expect(store.quotaHistory({from:"2026-12-11T12:00:00Z"})).toHaveLength(1);
    expect(store.quotaHistory({to:"2026-12-11T13:00:00+01:00"})).toHaveLength(0);
  }finally{store.close();}
}));

test("account identity and filtering survive reindexing old raw history",async()=>temporary(async root=>{
  const store=await Store.open(root);
  try{
    const name=await store.save("usage",JSON.stringify([{...raw(),auth_index:"one"},{...raw(),authIndex:"two"},raw()]));
    // Simulate the old normalization, where saved request records lacked account identity.
    store.db.exec("UPDATE usage SET data=json_remove(data,'$.authIndex'); UPDATE sources SET digest='old-format'");
    await store.indexFile("usage",name);
    expect(store.requests({account:"one"}).rows[0].authIndex).toBe("one");
    expect(store.requests({account:"two"}).total).toBe(1);
    expect((store.summary({account:"one"}).totals as any).requests).toBe(1);
    expect(store.requests({account:"missing"}).total).toBe(0);
    expect(store.requests().total).toBe(3);
  }finally{store.close();}
}));

test("local summaries use actual hour boundaries and retain repeated hours",async()=>temporary(async root=>{
  const store=await Store.open(root);
  try{
    await store.save("usage",JSON.stringify([
      raw("2026-12-11T20:29:00Z"),raw("2026-12-11T20:31:00Z"),
      raw("2026-11-01T05:30:00Z"),raw("2026-11-01T06:30:00Z")
    ]));
    const local=store.summary({from:"2026-12-01"},"Asia/Tehran");
    expect(Object.keys(local.byDay)).toEqual(["2026-12-11","2026-12-12"]);
    expect(Object.keys(local.byHour)).toEqual(["2026-12-11T19:30:00Z","2026-12-11T20:30:00Z"]);
    const fall=store.summary({to:"2026-12-01"},"America/New_York");
    expect(Object.keys(fall.byHour)).toEqual(["2026-11-01T05:00:00Z","2026-11-01T06:00:00Z"]);
    expect(store.summary({from:"2026-12-01"}).totals).toEqual(local.totals);
  }finally{store.close();}
}));

test("auth history survives recovery and reindexing without copying provider messages",async()=>temporary(async root=>{
  let store=await Store.open(root);
  const failed={...raw(),failed:true,auth_index:"one",fail:{status_code:401,body:JSON.stringify({error:{code:"auth_unavailable",message:"PRIVATE"}})}};
  const name=await store.save("usage",JSON.stringify([failed,{...failed,fail:{status_code:429,body:"rate limited"}}]));
  await store.save("usage",JSON.stringify([raw("2026-12-12T00:00:00Z")]));
  store.close();
  store=await Store.open(root);
  try {
    await store.sync();
    expect(store.authEvents()).toMatchObject([{account:"one",status:401,code:"auth_unavailable"}]);
    expect(store.requests().rows).toContainEqual(expect.objectContaining({statusCode:401,errorCode:"auth_unavailable"}));
    expect(JSON.stringify(store.requests())).not.toContain("PRIVATE");
    await Bun.write(join(root,"usage",name),"[]");
    await store.sync();
    expect(store.authEvents()).toEqual([]);
  } finally {store.close();}
}));
