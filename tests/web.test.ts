import {expect,test} from "bun:test";
import {Script} from "node:vm";
import {buildAssets} from "../scripts/assets";
import {updateChart} from "../src/web/shared";

test("search invalidates in-flight requests immediately, before the next debounced fetch",async()=>{
  const assets=await buildAssets();
  const nodes=new Map<string,any>(),pending:AbortSignal[]=[],timers:(()=>void)[]=[];
  const get=(id:string)=>{if(!nodes.has(id))nodes.set(id,{value:"",dataset:{},setAttribute(){},removeAttribute(){}});return nodes.get(id);};
  new Script(assets["/app.js"].body).runInNewContext({
    document:{getElementById:get,documentElement:{dataset:{}}},location:{pathname:"/usage"},window:{addEventListener(){}},
    localStorage:{getItem(){return null;},setItem(){}},matchMedia:()=>({matches:false}),URLSearchParams,AbortController,
    fetch(_path:string,init:any){pending.push(init.signal);return new Promise(()=>{});},
    setInterval(){},setTimeout(callback:()=>void){timers.push(callback);return timers.length;},clearTimeout(){},
  });
  expect(pending).toHaveLength(3);expect(pending[0].aborted).toBe(false);
  get("search").value="new search";get("search").oninput();
  expect(pending.every(signal=>signal.aborted)).toBe(true);expect(pending).toHaveLength(3);
  timers.at(-1)!();expect(pending).toHaveLength(6);expect(pending.at(-1)!.aborted).toBe(false);
});

test("unchanged chart nodes retain focus and updated charts restore the same observation",()=>{
  const original=globalThis.document;let active:any=null;
  class Element {
    dataset:Record<string,string>={};children:Element[]=[];focus(){active=this;}
    contains(node:any):boolean{return node===this||this.children.some(child=>child.contains(node));}
    replaceChildren(...children:Element[]){if(this.contains(active))active=null;this.children=children;}
    querySelectorAll():Element[]{return this.children.flatMap(child=>[child,...child.querySelectorAll()]);}
  }
  const root=new Element(),node=(key:string)=>{const value=new Element();value.dataset.focusKey=key;return value;};
  (globalThis as any).document={getElementById:()=>root,get activeElement(){return active;}};
  try{
    const first=node("observation-one");updateChart("chart","initial",()=>[first] as any);first.focus();
    updateChart("chart","initial",()=>{throw new Error("Unchanged chart rebuilt");});expect(active).toBe(first);
    const updated=node("observation-one");updateChart("chart","changed",()=>[updated,node("observation-two")] as any);expect(active).toBe(updated);
  }finally{if(original)(globalThis as any).document=original;else delete (globalThis as any).document;}
});

test("report-only cards hide poll-based usage freshness but retain quota observation freshness",async()=>{
  const assets=await buildAssets();
  class Element {
    value="";textContent="";dataset={};style={};children:Element[]=[];hidden=false;
    get options(){return this.children;}
    append(...children:Element[]){this.children.push(...children);}
    replaceChildren(...children:Element[]){this.children=children;}
    contains(){return false;}setAttribute(){}removeAttribute(){}
  }
  const nodes=new Map<string,Element>();
  const get=(id:string)=>{if(!nodes.has(id))nodes.set(id,new Element());return nodes.get(id)!;};
  const job={enabled:false,running:false,stale:true,lastSuccess:null,lastError:null,nextAttempt:null};
  const summary={choices:{models:[],providers:[]},totals:{requests:0,total:0,input:0,output:0,cached:0,failures:0,averageLatencyMs:null},byDay:{},byHour:{},byModel:{}};
  new Script(assets["/app.js"].body).runInNewContext({
    document:{getElementById:get,createElement:()=>new Element(),documentElement:new Element(),activeElement:null},location:{pathname:"/usage"},window:{addEventListener(){}},
    localStorage:{getItem(){return null;},setItem(){}},matchMedia:()=>({matches:false}),URLSearchParams,AbortController,
    async fetch(path:string){return {ok:true,async json(){return path.includes("summary")?summary:path.includes("requests")?{rows:[],total:0}:{usage:job,quota:{...job,lastObservedAt:null},accounts:[],history:{lastError:null}};}};},setInterval(){},
  });
  await Bun.sleep(0);
  expect(get("message").textContent).toBe("");
  const cards=get("collector-status").children;
  expect(cards).toHaveLength(2);
  expect(cards[0].children.map(child=>child.textContent).join(" ")).toContain("Collection disabled");
  expect(cards[0].children.map(child=>child.textContent).join(" ")).not.toContain("Freshness:");
  expect(cards[1].children.map(child=>child.textContent).join(" ")).toContain("Freshness: Stale");
});

test("cost cards show unavailable and partial estimates without turning pricing failures into report errors",async()=>{
  const assets=await buildAssets();
  class Element {
    value="";textContent="";dataset={};style={};children:Element[]=[];hidden=false;title="";
    get options(){return this.children;}
    append(...children:Element[]){this.children.push(...children);}
    replaceChildren(...children:Element[]){this.children=children;}
    contains(){return false;}setAttribute(){}removeAttribute(){}querySelectorAll(){return [];}
  }
  for(const state of ["unavailable","partial","unpriced"]){
    const available=state!=="unavailable",partial=state==="partial";
    const nodes=new Map<string,Element>();const get=(id:string)=>{if(!nodes.has(id))nodes.set(id,new Element());return nodes.get(id)!;};
    const job={enabled:false,running:false,stale:false,lastSuccess:null,lastError:null,nextAttempt:null};
    const totals={requests:2,total:20,input:10,output:10,cached:0,failures:0,averageLatencyMs:null,costUsd:partial?0.25:null,pricedRequests:partial?1:0,unpricedRequests:partial?1:2,assumedPriceRequests:partial?1:0};
    const summary={choices:{models:[],providers:[]},totals,byDay:{"2026-12-11":totals},byHour:{},byModel:{example:totals},pricing:{available,enabled:true,observedAt:"2026-12-13T00:00:00Z"}};
    new Script(assets["/app.js"].body).runInNewContext({
      document:{getElementById:get,createElement:()=>new Element(),documentElement:new Element(),activeElement:null},location:{pathname:"/usage"},window:{addEventListener(){}},
      localStorage:{getItem(){return null;},setItem(){}},matchMedia:()=>({matches:false}),URLSearchParams,AbortController,
      async fetch(path:string){return {ok:true,async json(){return path.includes("summary")?summary:path.includes("requests")?{rows:[],total:0}:{usage:job,quota:job,accounts:[],history:{lastError:null}};}};},setInterval(){},
    });
    await Bun.sleep(0);
    expect(get("message").textContent).toBe("");
    const cost=get("usage-cards").children.at(-1)!;
    expect(cost.children[1].textContent).toBe(partial?"$0.25":available?"Unpriced":"Cost unavailable");
    expect(cost.children[0].textContent).toBe(partial?"Estimated API token cost (partial)":"Estimated API token cost");
    expect(get("pricing-note").textContent).toContain(partial?"earliest saved prices":available?"LiteLLM":"Cost unavailable");
    expect(get("daily-cost").children).toHaveLength(1);
    expect(get("models").children[0].children[0].children[1].textContent).toContain(partial?"$0.25":available?"Unpriced":"Cost unavailable");
    if(available){expect(get("daily").children[0].children[0].title).toContain(partial?"$0.25":"Unpriced");expect(get("daily-cost").children[0].children[0].title).toContain(partial?"$0.25":"Unpriced");}
  }
});
