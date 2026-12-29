import {expect,test} from "bun:test";
import {mkdtemp,readdir,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {Pricing,normalize,type Snapshot} from "../src/pricing/catalog";
import {extract} from "../src/models/usage";
import {Store} from "../src/storage/store";
import {createHandler} from "../src/api/handler";
import {Collectors} from "../src/collectors/jobs";
import {loadConfig} from "../src/config";

const raw={"example":{litellm_provider:"openai",mode:"chat",input_cost_per_token:2e-6,output_cost_per_token:10e-6,cache_read_input_token_cost:0.1e-6,cache_creation_input_token_cost:2.5e-6,cache_creation_input_token_cost_above_12hr:5e-6,input_cost_per_token_above_272k_tokens:4e-6,output_cost_per_token_above_272k_tokens:15e-6,cache_read_input_token_cost_above_272k_tokens:0.2e-6,cache_creation_input_token_cost_above_272k_tokens:5e-6,input_cost_per_token_priority:8e-6,output_cost_per_token_priority:30e-6,cache_read_input_token_cost_priority:0.4e-6}};
const commit="a".repeat(40);
function snapshot(observedAt="2026-12-10T00:00:00.000Z",rates=raw):Snapshot{
  const models=normalize(rates),hash=new Bun.CryptoHasher("sha256").update(JSON.stringify(models)).digest("hex");
  return {version:1,observedAt,models,hash,commit,sourceUrl:`https://raw.githubusercontent.com/BerriAI/litellm/${commit}/model_prices_and_context_window.json`};
}
const usage=(extra:Record<string,any>={})=>extract({model:"example",provider:"codex",timestamp:"2026-12-11T00:00:00Z",tokens:{input_tokens:1000,output_tokens:100,cached_tokens:800,cache_creation_tokens:50,reasoning_tokens:80},...extra});
async function temporary(run:(directory:string)=>Promise<void>){const directory=await mkdtemp(join(tmpdir(),"cpa-pricing-"));try{await run(directory);}finally{await rm(directory,{recursive:true,force:true});}}

test("pricing separates cache and output, applies served tiers and long context, and never double bills reasoning",()=>{
  const pricing=new Pricing("unused");pricing.snapshots=[snapshot()];
  const parts=pricing.estimate(usage(),true).parts!;
  expect(parts.input).toBeCloseTo(.0003,10);
  expect(parts.output).toBeCloseTo(.001,10);
  expect(parts.cache).toBeCloseTo(.000205,10);
  expect(pricing.estimate(usage()).usd).toBeCloseTo(0.001505,10);
  expect(pricing.estimate(usage({tokens:{input_tokens:1000,output_tokens:100,cached_tokens:800,cache_creation_tokens:50,cache_creation_12h_tokens:50}})).usd).toBeCloseTo(0.00163,10);
  expect(pricing.estimate(usage({service_tier:"priority",response_service_tier:"default"})).usd).toBeCloseTo(0.001505,10);
  expect(pricing.estimate(usage({effective_service_tier:"priority",response_service_tier:"default",tokens:{input_tokens:1000,output_tokens:100,cached_tokens:800}})).usd).toBeCloseTo(0.00492,10);
  expect(pricing.estimate(usage({response_service_tier:"priority",tokens:{input_tokens:1000,output_tokens:100,cached_tokens:800}})).usd).toBeCloseTo(0.00492,10);
  expect(pricing.estimate(usage({tokens:{input_tokens:300000,output_tokens:100,cached_tokens:280000}})).usd).toBeCloseTo(0.1375,10);
  expect(pricing.estimate(usage({tokens:{input_tokens:272000,output_tokens:100}})).usd).toBeCloseTo(0.545,10);
  expect(pricing.estimate(usage({provider:"anthropic"})).reason).toBe("Unpriced model");
  expect(pricing.estimate(usage({service_tier:"mystery"})).reason).toBe("Unpriced service tier");
  expect(pricing.estimate(usage({tokens:{input_tokens:1000,output_tokens:100,cached_tokens:2000}})).usd).toBeNull();
  expect(pricing.estimate(usage({tokens:{total_tokens:500}})).usd).toBeNull();
  expect(pricing.estimate(usage({tokens:{}})).reason).toBe("Missing token counts");
  expect(pricing.estimate(usage({tokens:{input_tokens:0,output_tokens:0}})).usd).toBe(0);
  expect(pricing.estimate(usage({tokens:{input_tokens:100,output_tokens:100,total_tokens:250}})).reason).toBe("Incomplete token breakdown");
});

test("saved observations retain historical rates and label prehistory assumptions",()=>{
  const pricing=new Pricing("unused"),first=snapshot(),second=snapshot("2026-12-12T00:00:00.000Z",{example:{...raw.example,input_cost_per_token:4e-6}});
  pricing.snapshots=[first,second];
  expect(pricing.estimate(usage()).snapshot).toBe(first.hash);
  expect(pricing.estimate(usage({timestamp:second.observedAt}))).toMatchObject({snapshot:second.hash,basis:"observed"});
  expect(pricing.estimate(usage({timestamp:"2026-12-01T00:00:00Z"}))).toMatchObject({snapshot:first.hash,basis:"earliest"});
  expect(pricing.estimate(usage({timestamp:null})).basis).toBe("earliest");
  expect(pricing.estimate(usage({timestamp:second.observedAt})).usd).toBeCloseTo(0.001805,10);
});

test("catalog normalizes only usable token pricing and preserves explicit free rates",()=>{
  expect(()=>normalize({bad:{}})).toThrow();
  const models=normalize({...raw,invalid:{...raw.example,input_cost_per_token:-1},free:{...raw.example,input_cost_per_token:0,output_cost_per_token:0},audio:{...raw.example,mode:"audio_transcription"}});
  expect(Object.keys(models)).toEqual(["example","free"]);
  const pricing=new Pricing("unused");pricing.snapshots=[{...snapshot(),models}];
  expect(pricing.estimate(usage({model:"free",tokens:{input_tokens:100,output_tokens:100}})).usd).toBe(0);
  const noCache=normalize({example:{...raw.example,cache_read_input_token_cost:undefined}});pricing.snapshots=[{...snapshot(),models:noCache}];
  expect(pricing.estimate(usage()).reason).toBe("Missing token rate");
});

test("downloads pin a revision, persist atomic snapshots, reload offline, and retain prices on failure",async()=>temporary(async directory=>{
  const calls:string[]=[];
  const request=(async(url:any)=>{calls.push(String(url));return calls.length===1?Response.json([{sha:commit}]):Response.json(raw);}) as typeof fetch;
  const pricing=new Pricing(directory,request);await pricing.load();
  expect(pricing.estimate(usage()).reason).toBe("Cost unavailable");
  await Promise.all([pricing.refresh(),pricing.refresh()]);
  expect(calls).toHaveLength(2);expect(calls[1]).toContain(`/${commit}/`);
  expect(pricing.status()).toMatchObject({available:true,commit,snapshots:1});
  expect((await readdir(directory)).filter(file=>file.endsWith(".json"))).toHaveLength(1);
  expect((await readdir(directory)).some(file=>file.endsWith(".tmp"))).toBe(false);
  await pricing.refresh();expect(calls).toHaveLength(2);
  const offline=new Pricing(directory,(async()=>{throw new Error("offline");}) as typeof fetch);await offline.load();await offline.refresh();
  expect(offline.snapshots).toHaveLength(1);expect(offline.estimate(usage()).usd).toBeCloseTo(0.001505,10);
  await Bun.write(join(directory,"broken.json"),"{");
  const reopened=new Pricing(directory,request,false);await reopened.load();await reopened.refresh();
  expect(reopened.status().available).toBe(true);expect(calls).toHaveLength(2);
  await Promise.all([pricing.close(),offline.close(),reopened.close()]);
}));

test("failed first downloads stay unavailable and malformed catalogs never replace valid data",async()=>temporary(async directory=>{
  for(const response of [new Response("unavailable",{status:503}),Response.json([{sha:"bad"}])]){
    const pricing=new Pricing(directory,(async()=>response) as typeof fetch);await pricing.refresh();expect(pricing.status().available).toBe(false);await pricing.close();
  }
  let calls=0;const pricing=new Pricing(directory,(async()=>++calls===1?Response.json([{sha:commit}]):Response.json({broken:{}})) as typeof fetch);
  pricing.snapshots=[snapshot()];await pricing.refresh();expect(pricing.snapshots).toHaveLength(1);expect(pricing.estimate(usage()).usd).not.toBeNull();await pricing.close();
}));

test("saved prices become available as one complete sorted catalog",async()=>temporary(async directory=>{
  const snapshots=[snapshot("2026-12-12T00:00:00.000Z"),snapshot("2026-12-10T00:00:00.000Z"),snapshot("2026-12-11T00:00:00.000Z")];
  for(const [index,value] of snapshots.entries())await Bun.write(join(directory,`${index}.json`),JSON.stringify(value));
  const pricing=new Pricing(directory,fetch,false);
  let loaded=false;
  const loading=pricing.load().finally(()=>{loaded=true;});
  try {
    while(!loaded){expect([0,3]).toContain(pricing.snapshots.length);await new Promise<void>(resolve=>setImmediate(resolve));}
    await loading;
    expect(pricing.snapshots.map(value=>value.observedAt)).toEqual(snapshots.map(value=>value.observedAt).sort());
  }finally{await loading;await pricing.close();}
}));

test("filtered APIs aggregate priced and unpriced requests without exposing raw metadata",async()=>temporary(async directory=>{
  const store=await Store.open(directory);const config=loadConfig({COLLECT:"false",PRICING:"false"},directory);const collectors=new Collectors(config,store);
  try{
    // Save raw records, not normalized rows.
    await store.save("usage",JSON.stringify([
      {session_id:"sample",timestamp:"2026-12-11T00:00:00Z",model:"example",provider:"codex",tokens:{input_tokens:1000,output_tokens:100,cached_tokens:800,cache_creation_tokens:50},api_key:"SECRET"},
      {timestamp:"2026-12-12T00:00:00Z",model:"missing",provider:"codex",tokens:{input_tokens:1,output_tokens:1}},
    ]));
    const handler=createHandler(store,collectors);const get=(path:string)=>handler(new Request("http://localhost"+path));
    expect((await get("/api/usage/summary").json()).totals).toMatchObject({costUsd:null,pricedRequests:0,unpricedRequests:2});
    store.pricing=new Pricing("unused");store.pricing.snapshots=[snapshot()];
    const summary=await get("/api/usage/summary").json();expect(summary.totals).toMatchObject({pricedRequests:1,unpricedRequests:1});expect(summary.totals.costUsd).toBeCloseTo(0.001505,10);
    expect(summary.byDay["2026-12-12"].costUsd).toBeNull();
    expect((await get("/api/usage/sessions?date=2026-12-11").json()).events[0].costUsd).toBeCloseTo(summary.totals.costUsd,10);
    expect((await get("/api/usage/summary?model=example").json()).totals).toMatchObject({pricedRequests:1,unpricedRequests:0});
    expect((await get("/api/usage/summary?model=nothing").json()).totals).toMatchObject({requests:0,costUsd:null});
    const response=await get("/api/usage/requests?model=example").text();expect(response).not.toContain("SECRET");expect(JSON.parse(response).rows[0].cost.usd).toBeCloseTo(0.001505,10);
  }finally{await collectors.stop();store.close();}
}));
