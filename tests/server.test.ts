import {createHandler} from "../src/api/handler";
import {changeReader} from "../src/web/changes";
import { expect,test,spyOn } from "bun:test";
import { mkdtemp,rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config";
import { startServer } from "../src/server";
import { Collectors } from "../src/collectors/jobs";
import { Store } from "../src/storage/store";
import { Pricing } from "../src/pricing/catalog";

async function temporary(run:(directory:string)=>Promise<void>){const directory=await mkdtemp(join(tmpdir(),"cpa-server-"));try{await run(directory);}finally{await rm(directory,{recursive:true,force:true});}}
async function waitFor(condition:()=>boolean){const end=Date.now()+5000;while(!condition()){if(Date.now()>end)throw new Error("Timed out");await Bun.sleep(5);}}

test("startup serves HTTP and starts collectors while saved pricing and history are still loading",async()=>temporary(async root=>{
  const gate=Promise.withResolvers<void>();
  const load=Pricing.prototype.load,importLegacy=Store.prototype.importLegacy;
  const pricingLoad=spyOn(Pricing.prototype,"load").mockImplementation(async function(){await gate.promise;await load.call(this);});
  const historyLoad=spyOn(Store.prototype,"importLegacy").mockImplementation(async function(legacy){await gate.promise;await importLegacy.call(this,legacy);});
  const endpoint=Bun.serve({hostname:"127.0.0.1",port:0,fetch(request){return Response.json(new URL(request.url).pathname.endsWith("credentials")?{files:[]}:[]);}});
  await Bun.write(join(root,"usage","old.json"),'[{"model":"loaded-later"}]');
  const starting=startServer({...loadConfig({PRICING:"false"},root),port:0,password:"test",managementUrl:endpoint.url.href.replace(/\/$/,""),usageUrl:endpoint.url.href});
  let timeout:ReturnType<typeof setTimeout>|undefined;
  try {
    const app=await Promise.race([starting,new Promise<never>((_,reject)=>{timeout=setTimeout(()=>reject(new Error("Startup waited for background data")),1000);})]);
    const status=await(await fetch(new URL("/api/status",app.server.url))).json();
    expect(status.history.running).toBe(true);expect(status.pricing.available).toBe(false);
    expect(status.usage.lastAttempt).not.toBeNull();
    expect((await fetch(new URL("/api/usage/summary",app.server.url))).status).toBe(200);
    gate.resolve();await app.syncHistory();
    expect(app.store.requests().total).toBe(1);
  }finally{
    clearTimeout(timeout);gate.resolve();await(await starting).close();
    pricingLoad.mockRestore();historyLoad.mockRestore();endpoint.stop(true);
  }
}));

test("connection failures identify usage and credentials URLs and redact the password",async()=>temporary(async root=>{
  const endpoint=Bun.serve({hostname:"127.0.0.1",port:0,fetch(){return new Response();}});
  const base=endpoint.url.href;await endpoint.stop(true);
  const app=await startServer({...loadConfig({PRICING:"false"},root),port:0,password:"PRIVATE_PASSWORD",usageUrl:base+"usage/PRIVATE_PASSWORD",managementUrl:base+"management",retryDelayMs:1});
  try {
    await waitFor(()=>app.collectors.usage.lastError!==null);
    await app.collectors.runQuota();
    expect(app.collectors.usage.lastError).toContain(base+"usage/[redacted]");
    expect(app.collectors.quota.lastError).toContain(base+"management/credentials");
    expect(JSON.stringify(app.collectors.status())).not.toContain("PRIVATE_PASSWORD");
    expect((await fetch(new URL("/api/status",app.server.url))).status).toBe(200);
  }finally{await app.close();}
}));

test("HTTP errors redact URL-encoded and form-encoded passwords",async()=>temporary(async root=>{
  const password="example+[password] with spaces";
  const endpoint=Bun.serve({hostname:"127.0.0.1",port:0,fetch(){return new Response("unavailable",{status:503});}});
  const store=await Store.open(join(root,"data"));
  try {
    const forms=[encodeURI(password),encodeURIComponent(password),new URLSearchParams({password}).toString().slice(9)];
    const encodings=[...forms,...forms.map(value=>value.replace(/%[0-9A-F]{2}/g,escape=>escape.toLowerCase()))];
    for(const url of [...encodings.map(encoded=>endpoint.url.href+"?password="+encoded),new URL("/"+password,endpoint.url).href]){
      const jobs=new Collectors({...loadConfig({},root),password,usageUrl:url,managementUrl:url,retryDelayMs:1},store);
      try {
        jobs.start();await waitFor(()=>jobs.usage.lastError!==null);await jobs.runQuota();
        expect(jobs.usage.lastError).toContain("[redacted]");
        const status=JSON.stringify(jobs.status());expect(status).not.toContain(password);
        for(const encoded of encodings)expect(status).not.toContain(encoded);
      }finally{await jobs.stop();}
    }
  }finally{store.close();await endpoint.stop(true);}
}));

test("body transfer timeouts include usage and quota endpoint URLs",async()=>temporary(async root=>{
  let stallCredentials=true;
  const endpoint=Bun.serve({hostname:"127.0.0.1",port:0,fetch(request){
    if(!stallCredentials&&new URL(request.url).pathname.endsWith("credentials"))return Response.json({files:[{provider:"codex",auth_index:"one"}]});
    return new Response(new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode("{"));}}));
  }});
  const base=endpoint.url.href;
  const app=await startServer({...loadConfig({PRICING:"false"},root),port:0,password:"test",usageUrl:base+"usage",managementUrl:base+"management",requestTimeoutMs:50,retryDelayMs:1});
  try {
    await waitFor(()=>app.collectors.usage.lastError!==null);await app.collectors.runQuota();
    expect(app.collectors.usage.lastError).toContain(base+"usage");
    expect(app.collectors.quota.lastError).toContain(base+"management/credentials");
    stallCredentials=false;await app.collectors.runQuota();
    expect(app.collectors.status().accounts[0].lastError).toContain(base+"management/requests/api-call");
  }finally{await app.close();await endpoint.stop(true);}
}));

test("HTTP server ingests legacy and new history automatically and serves only normalized data",async()=>temporary(async root=>{
  await Bun.write(join(root,"usage","old.json"),JSON.stringify([{timestamp:"2026-12-11T12:00:00Z",auth_index:"account-one",model:"one",tokens:{total_tokens:5},api_key:"SECRET"}]));
  const app=await startServer({...loadConfig({PRICING:"false"},root),port:0},{"/":{body:"<h1>Test</h1>",contentType:"text/html"}},false);
  const get=(path:string)=>fetch(new URL(path,app.server.url));
  try {
    await app.syncHistory();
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

test("subscription failures include the endpoint without exposing the account ID",async()=>temporary(async root=>{
  const accountId="PRIVATE_ACCOUNT_ID";
  let calls=0;
  const endpoint=Bun.serve({hostname:"127.0.0.1",port:0,fetch(request){
    if(new URL(request.url).pathname.endsWith("credentials"))return Response.json({files:[{provider:"codex",auth_index:"one",chatgpt_account_id:accountId}]});
    calls++; return Response.json({status_code:401,body:JSON.stringify({error:{code:"token_revoked",message:accountId}})});
  }});
  const app=await startServer({...loadConfig({PRICING:"false"},root),port:0,password:"test",managementUrl:endpoint.url.href.replace(/\/$/,""),retryDelayMs:1},{},false);
  try {
    await app.collectors.runQuota();
    const status=await(await fetch(new URL("/api/status",app.server.url))).text();
    expect(calls).toBe(3);
    expect(JSON.parse(status).authEvents).toMatchObject([{status:401,code:"token_revoked",account:"one"}]);
    expect(status).toContain("https://chatgpt.com/backend-api/subscriptions?account_id=[redacted]");
    expect(status).not.toContain(accountId);
  }finally{await app.close();await endpoint.stop(true);}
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
    await app.syncHistory();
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
    await app.syncHistory();
    const status=await(await fetch(new URL("/api/status",app.server.url))).json();
    expect(status.collectionEnabled).toBe(false);expect(status.usage.enabled).toBe(false);expect(status.quota.enabled).toBe(false);
    expect(status.usage.nextAttempt).toBeNull();expect(status.quota.nextAttempt).toBeNull();
    expect((await(await fetch(new URL("/api/usage/summary",app.server.url))).json()).totals.total).toBe(3);
    await Bun.write(join(root,"data","usage","later.json"),'[{"model":"offline","tokens":{"total_tokens":2}}]');await app.syncHistory();
    expect(app.store.requests().total).toBe(2);
    await Bun.sleep(50);expect(requests).toBe(0);expect(app.collectors.usage.lastAttempt).toBeNull();expect(app.collectors.quota.lastAttempt).toBeNull();
  }finally{await app.close();endpoint.stop(true);}
}));

test("compressed quota snapshots, catch-up, deletion, ID reuse and restart",async()=>temporary(async root=>{
  const store=await Store.open(root);
  const makeHandler=()=>createHandler(store,new Collectors(loadConfig({}),store));
  let handle=makeHandler();
  const server=Bun.serve({port:0,hostname:"127.0.0.1",fetch:request=>handle(request)});
  try{
    const url=new URL("/api/quota/history",server.url).href;
    const insert=(id:number,time:string)=>{
      const point={observedAt:time,accountName:"Test account",authIndex:"one",scope:"main",kind:"weekly",usedPercent:10};
      store.db.run("INSERT OR REPLACE INTO quota VALUES(?, 'test', ?, 'one', 'weekly', 'main', ?)",[id,time,JSON.stringify(point)]);
    };
    for(let i=1;i<=100;i++)insert(i,"2026-01-03");
    const compressed=await fetch(url,{headers:{"Accept-Encoding":"gzip"},decompress:false});
    expect(compressed.headers.get("Content-Encoding")).toBe("gzip");
    const bytes=await compressed.bytes();
    expect(bytes.length).toBeLessThan(Bun.gunzipSync(bytes).length/10);
    const cached=await fetch(url,{headers:{"If-None-Match":compressed.headers.get("ETag")!}});
    expect(cached.status).toBe(304);expect(await cached.text()).toBe("");
    const reader=changeReader(url,"observedAt"),read=()=>reader(new AbortController().signal);
    const first=await read();expect(first).toHaveLength(100);
    expect(await read()).toBe(first);
    const snapshot=await (await fetch(url+"?changes=1")).json();
    const since=url+"?changes=1&since="+snapshot.cursor;
    insert(3,"2026-01-01");store.db.run("DELETE FROM quota WHERE id=2");
    const patch=await (await fetch(since)).json();
    expect(patch.deleted).toEqual([2]);expect(patch.rows.map((row:any)=>row.id)).toEqual([3]);
    // Another tab advanced the journal while this reader was disconnected.
    insert(2,"2026-01-02");store.db.run("DELETE FROM quota WHERE id=100");
    const result=await read();
    expect(result.map(row=>row.id)).toEqual(store.quotaRows().map(row=>row.id));
    expect(result[0].observedAt).toBe("2026-01-01");
    expect(await read()).toBe(result);
    handle=makeHandler();store.db.run("DELETE FROM quota WHERE id>5");
    expect((await read()).map(row=>row.id)).toEqual([3,2,1,4,5]);
  }finally{await server.stop(true);store.close();}
}));

test("value feed sends only matching fields and updates when prices arrive",async()=>temporary(async root=>{
  const store=await Store.open(root);
  try{
    store.pricing=new Pricing(root);
    const handle=createHandler(store,new Collectors(loadConfig({}),store));
    const get=(since="")=>handle(new Request("http://localhost/api/usage/costs?changes=1&since="+since));
    const timestamp="2026-03-01T00:00:00Z";
    const usage={timestamp,authIndex:"one",provider:"openai",model:"m",input:5,output:0,total:5,cached:0,cacheWrite:0,uncached:5};
    store.db.run("INSERT INTO usage VALUES(1,'sample',?,'m','openai',0,?)",[timestamp,JSON.stringify(usage)]);
    const snapshot=await get().json();
    expect(snapshot.rows).toEqual([{id:1,timestamp,authIndex:"one",cost:{usd:null,basis:null}}]);
    expect(get(snapshot.cursor).status).toBe(204);
    store.pricing.snapshots.push({version:1,observedAt:timestamp,sourceUrl:"",commit:"test",hash:"test",models:{m:{provider:"openai",rates:{input_cost_per_token:1,output_cost_per_token:1}}}});
    const delta=await get(snapshot.cursor).json();
    expect(delta.reset).toBe(false);expect(delta.rows[0].cost).toEqual({usd:5,basis:"observed",parts:{input:5,output:0,cache:0}});
    store.db.run("DELETE FROM usage");
    expect((await get(delta.cursor).json()).deleted).toEqual([1]);
  }finally{store.close();}
}));
