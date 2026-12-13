import { expect,test } from "bun:test";
import { mkdtemp,rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config";
import { startServer } from "../src/server";
import { Collectors } from "../src/collectors/jobs";
import { Store } from "../src/storage/store";

async function temporary(run:(directory:string)=>Promise<void>){const directory=await mkdtemp(join(tmpdir(),"cpa-server-"));try{await run(directory);}finally{await rm(directory,{recursive:true,force:true});}}
async function waitFor(condition:()=>boolean){const end=Date.now()+5000;while(!condition()){if(Date.now()>end)throw new Error("Timed out");await Bun.sleep(5);}}

test("HTTP server ingests legacy and new history automatically and serves only normalized data",async()=>temporary(async root=>{
  await Bun.write(join(root,"usage","old.json"),JSON.stringify([{timestamp:"2026-12-11T12:00:00Z",auth_index:"account-one",model:"one",tokens:{total_tokens:5},api_key:"SECRET"}]));
  const app=await startServer({...loadConfig({PRICING:"false"},root),port:0},{"/":{body:"<h1>Test</h1>",contentType:"text/html"}},false);
  const get=(path:string)=>fetch(new URL(path,app.server.url));
  try {
    expect((await (await get("/api/usage/summary")).json()).totals.requests).toBe(1);
    expect(await (await get("/")).text()).toBe("<h1>Test</h1>");
    expect((await get("/api/usage/requests?from=2026-12-11T12:00:00Z")).status).toBe(200);
    expect((await (await get("/api/usage/requests?to=2026-12-11T12:00:00Z")).json()).total).toBe(0);
    expect(await (await get("/api/usage/requests")).text()).not.toContain("SECRET");
    expect((await (await get("/api/usage/requests?account=account-one")).json()).rows[0].authIndex).toBe("account-one");
    expect((await (await get("/api/usage/summary?account=missing")).json()).totals.requests).toBe(0);
    expect((await get("/api/usage/requests?limit=-1")).status).toBe(400);
    expect((await get("/api/quota/history?from=bad")).status).toBe(400);
    expect((await get("/.env")).status).toBe(404);
    expect((await fetch(new URL("/api/status",app.server.url),{method:"POST"})).status).toBe(405);
    await Bun.write(join(root,"data","usage","new.json"),"[{\"model\":\"two\"}]");await app.syncHistory();
    expect((await (await get("/api/usage/summary")).json()).totals.requests).toBe(2);
    expect((await (await get("/api/status")).json()).usage.stale).toBe(true);
  }finally{await app.close();}
}));

test("quota retries only failures, preserves successful accounts, then waits for the next cycle",async()=>temporary(async root=>{
  const counts=new Map<string,number>();
  const endpoint=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(request){
    if(new URL(request.url).pathname.endsWith("credentials"))return Response.json({files:[{provider:"codex",auth_index:"bad",name:"Bad"},{provider:"codex",auth_index:"good",name:"Good"}]});
    const body=await request.json();const key=body.authIndex+":"+(body.url.includes("wham/usage")?"usage":"credits");counts.set(key,(counts.get(key)??0)+1);
    if(body.authIndex==="bad")return Response.json({status_code:503,body:"unavailable"});
    return Response.json({status_code:200,body:{rate_limit:{primary_window:{used_percent:20,limit_window_seconds:18000,reset_at:1800000000}}}});
  }});
  const store=await Store.open(join(root,"data"));
  const jobs=new Collectors({...loadConfig({},root),managementUrl:endpoint.url.href.replace(/\/$/,""),password:"test",retryDelayMs:1},store);
  try {
    await Promise.all([jobs.runQuota(),jobs.runQuota()]);
    expect(counts.get("bad:usage")).toBe(3);expect(counts.get("bad:credits")).toBe(3);expect(counts.get("good:usage")).toBe(1);
    expect(store.quotaHistory()).toHaveLength(1);
    expect(jobs.status().quota.lastError).toContain("bad");expect(jobs.status().quota.lastSuccess).not.toBeNull();
    expect(jobs.status().quota.nextAttempt).not.toBeNull();
    await Bun.sleep(20);expect(counts.get("bad:usage")).toBe(3);
  }finally{await jobs.stop();store.close();endpoint.stop(true);}
}));

test("unavailable collectors do not stop HTTP serving and can be shut down during retries",async()=>temporary(async root=>{
  const endpoint=Bun.serve({hostname:"127.0.0.1",port:0,fetch(){return new Response("unavailable",{status:503});}});
  const app=await startServer({...loadConfig({PRICING:"false"},root),port:0,password:"test",managementUrl:endpoint.url.href.replace(/\/$/,""),usageUrl:endpoint.url.href,usageIntervalMs:20,retryDelayMs:1000});
  try{
    await waitFor(()=>app.collectors.usage.lastError!==null);
    expect((await fetch(new URL("/api/status",app.server.url))).status).toBe(200);
    expect((await fetch(new URL("/api/usage/summary",app.server.url))).status).toBe(200);
  }finally{await app.close();endpoint.stop(true);}
}));

test("collector status never exposes malformed response bodies and accounts advertise their next poll",async()=>temporary(async root=>{
  let mode="credentials";
  const secret="PRIVATE_UPSTREAM_VALUE";
  const endpoint=Bun.serve({hostname:"127.0.0.1",port:0,fetch(request){
    if(new URL(request.url).pathname.endsWith("credentials"))return mode==="credentials"?new Response(`{\"${secret}\":`):Response.json({files:[{provider:"codex",auth_index:"one"}]});
    if(mode==="envelope")return new Response(`{\"${secret}\":`);
    return Response.json({status_code:200,body:`{\"${secret}\":`});
  }});
  const app=await startServer({...loadConfig({PRICING:"false"},root),port:0,password:"test",managementUrl:endpoint.url.href.replace(/\/$/,""),retryDelayMs:1},{},false);
  try {
    for(const value of ["credentials","envelope","body"]){mode=value;await app.collectors.runQuota();const status=await(await fetch(new URL("/api/status",app.server.url))).text();expect(status).not.toContain(secret);expect(status).toContain("Invalid");}
    const status=app.collectors.status();expect(status.accounts[0].nextAttempt).toBe(status.quota.nextAttempt);expect(status.accounts[0].nextAttempt).not.toBeNull();
    await Bun.write(join(root,"data","usage","bad.json"),`{\"${secret}\":`);
    await expect(app.store.indexFile("usage","bad.json")).rejects.not.toThrow(secret);
  }finally{await app.close();endpoint.stop(true);}
}));

test("legacy import errors do not hide current data or warnings",async()=>temporary(async root=>{
  await Bun.write(join(root,"data","usage","current.json"),"[{\"model\":\"current\"}]");
  await Bun.write(join(root,"broken-legacy"),"not a directory");
  const config={...loadConfig({PRICING:"false"},root),port:0,legacy:{usage:[join(root,"broken-legacy")],quota:[]}};
  const app=await startServer(config,{},false);
  try {
    expect(app.store.requests().total).toBe(1);
    const status=await(await fetch(new URL("/api/status",app.server.url))).json();
    expect(status.history.lastError).toContain("Legacy history import failed");expect(status.history.warnings).toHaveLength(1);
    // An import warning must also survive the successful index scan that follows it.
    app.store.importLegacy=async()=>{app.store.warnings.push("Could not import test source");};
    await app.syncHistory();
    const updated=await(await fetch(new URL("/api/status",app.server.url))).json();
    expect(updated.history.warnings).toContain("Could not import test source");expect(app.store.requests().total).toBe(1);
  }finally{await app.close();}
}));

test("report-only mode indexes local history and serves reports without any upstream requests",async()=>temporary(async root=>{
  let requests=0;
  const endpoint=Bun.serve({hostname:"127.0.0.1",port:0,fetch(){requests++;return new Response("Unexpected request",{status:500});}});
  await Bun.write(join(root,"data","usage","local.json"),'[{"model":"offline","tokens":{"total_tokens":3}}]');
  const config={...loadConfig({COLLECT:"false",PRICING:"false"},root),port:0,managementUrl:endpoint.url.href.replace(/\/$/,""),usageUrl:endpoint.url.href,usageIntervalMs:10};
  const app=await startServer(config);
  try {
    const status=await(await fetch(new URL("/api/status",app.server.url))).json();
    expect(status.collectionEnabled).toBe(false);expect(status.usage.enabled).toBe(false);expect(status.quota.enabled).toBe(false);
    expect(status.usage.nextAttempt).toBeNull();expect(status.quota.nextAttempt).toBeNull();
    expect((await(await fetch(new URL("/api/usage/summary",app.server.url))).json()).totals.total).toBe(3);
    await Bun.write(join(root,"data","usage","later.json"),'[{"model":"offline","tokens":{"total_tokens":2}}]');await app.syncHistory();
    expect(app.store.requests().total).toBe(2);
    await Bun.sleep(50);expect(requests).toBe(0);expect(app.collectors.usage.lastAttempt).toBeNull();expect(app.collectors.quota.lastAttempt).toBeNull();
  }finally{await app.close();endpoint.stop(true);}
}));
