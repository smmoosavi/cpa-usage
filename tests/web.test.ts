import {expect,test} from "bun:test";
import {Script} from "node:vm";
import {buildAssets} from "../scripts/assets";
import {updateChart} from "../src/web/shared";

test("search invalidates in-flight requests immediately, before the next debounced fetch",async()=>{
  const assets=await buildAssets();
  const nodes=new Map<string,any>(),pending:AbortSignal[]=[],timers:(()=>void)[]=[];
  const get=(id:string)=>{if(!nodes.has(id))nodes.set(id,{value:"",dataset:{},append(){},setAttribute(){},removeAttribute(){}});return nodes.get(id);};
  new Script(assets["/app.js"].body).runInNewContext({
    document:{getElementById:get,createElement:()=>({dataset:{},setAttribute(){},append(){}}),documentElement:{dataset:{}}},location:{pathname:"/usage"},window:{addEventListener(){}},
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

test("account value tab loads compact costs and calculates in the browser",async()=>{
  const assets=await buildAssets();
  expect(assets["/value"].body).toContain('id="value-view"');
  expect(assets["/weekly"].body).toContain('id="weekly-view"');
  class Element {
    value="";textContent="";dataset={};style={};children:Element[]=[];hidden=false;
    get options(){return this.children;}append(...children:Element[]){this.children.push(...children);}
    replaceChildren(...children:Element[]){this.children=children;}contains(){return false;}setAttribute(){}removeAttribute(){}
  }
  const nodes=new Map<string,Element>(),paths:string[]=[];
  const get=(id:string)=>{if(!nodes.has(id))nodes.set(id,new Element());return nodes.get(id)!;};
  const job={enabled:false,running:false,stale:false,lastSuccess:null,lastError:null,nextAttempt:null};
  const points=[0,20].map((used,index)=>({authIndex:"one",accountName:"Account",kind:"5-hour",scope:"main",durationSeconds:18000,startAt:"2026-12-11T00:00:00Z",endAt:"2026-12-11T05:00:00Z",observedAt:`2026-12-11T0${index}:00:00Z`,usedPercent:used,remainingPercent:100-used}));
  const requests=Array.from({length:201},()=>({authIndex:"one",timestamp:"2026-12-11T00:30:00Z",cost:{usd:1}}));
  new Script(assets["/app.js"].body).runInNewContext({
    Date:class extends Date {static now(){return Date.parse("2026-12-13");}},document:{getElementById:get,createElement:()=>new Element(),createElementNS:()=>new Element(),documentElement:new Element(),activeElement:null},location:{pathname:"/value"},window:{addEventListener(){}},
    localStorage:{getItem(){return null;},setItem(){}},matchMedia:()=>({matches:false}),URLSearchParams,AbortController,
    async fetch(path:string){paths.push(path);return {ok:true,async json(){
      if(path.includes("quota/history"))return snapshot(points);
      if(path.includes("usage/costs"))return snapshot(requests);
      return {usage:job,quota:job,accounts:[],history:{lastError:null}};
    }};},setInterval(){},
  });
  await Bun.sleep(0);
  expect(get("message").textContent).toBe("");
  expect(paths.filter(path=>path.includes("usage/costs"))).toHaveLength(1);
  expect(get("value-windows").children[0].children[4].textContent).toBe("$1,005.00");
  expect(get("value-charts").children).toHaveLength(1);
  expect(get("value-charts").children[0].children[0].children[0].textContent).toBe("Account · 5-hour");
  expect(get("usage-view").hidden).toBe(true);expect(get("value-view").hidden).toBe(false);
});

test("quota and value charts keep the same account and window order, including monthly",async()=>{
  const {renderQuota}=await import("../src/web/quota");
  const {renderValue}=await import("../src/web/value");
  const original=globalThis.document;
  class Element {
    value="";textContent="";dataset={};style={};children:Element[]=[];
    get options(){return this.children;}append(...children:Element[]){this.children.push(...children);}
    replaceChildren(...children:Element[]){this.children=children;}contains(){return false;}attrs:Record<string,string>={};
    setAttribute(key:string,value:string){this.attrs[key]=value;}
  }
  const nodes=new Map<string,Element>();const get=(id:string)=>{if(!nodes.has(id))nodes.set(id,new Element());return nodes.get(id)!;};
  (globalThis as any).document={getElementById:get,createElement:()=>new Element(),createElementNS:()=>new Element(),activeElement:null};
  const points:any[]=[];
  // Encounter order and latest-window order intentionally disagree with display order.
  for(const [name,authIndex,kind,durationSeconds] of [["Zulu","z","monthly",2592000],["Alpha","a","weekly",604800],["Alpha","a","5-hour",18000],["Alpha","a","monthly",2592000]] as const){
    for(const [index,usedPercent] of [10,30].entries())points.push({accountName:name,authIndex,kind,durationSeconds,scope:"main",scopeLabel:"Codex",source:"quota-api",intervalMs:600000,usedPercent,remainingPercent:100-usedPercent,startAt:"2026-12-01T00:00:00Z",endAt:new Date(Date.parse("2026-12-01T00:00:00Z")+durationSeconds*1000).toISOString(),observedAt:`2026-12-01T0${index}:00:00Z`});
  }
  const choices={accounts:[{authIndex:"a",name:"Alpha"},{authIndex:"z",name:"Zulu"}],kinds:["monthly","weekly","5-hour"],scopes:[{id:"main",label:"Codex"}]};
  try{
    renderQuota({points},choices);
    renderValue([...points].reverse(),["a","z"].map(authIndex=>({authIndex,timestamp:"2026-12-01T00:30:00Z",cost:{usd:30}})),choices);
    const titles=(id:string)=>get(id).children.map(panel=>panel.children[0].children[0].textContent.replace(" · Codex", ""));
    expect(titles("quota-charts")).toEqual(["Alpha · 5-hour","Alpha · weekly","Alpha · monthly","Zulu · monthly"]);
    expect(titles("value-charts")).toEqual(titles("quota-charts"));
    const {renderWeekly}=await import("../src/web/weekly");
    const reset=Date.parse("2026-12-08T00:00:00Z");
    renderWeekly(points,[{authIndex:"a",timestamp:"2026-12-01T00:30:00Z",cost:{usd:30}}],reset-86400000,reset);
    const weeklyPaths=()=>get("weekly-charts").children[0].children[1].children[0].children.filter(n=>n.attrs.d).map(n=>n.attrs.d);
    expect(weeklyPaths()).toEqual(["M90 205H976"]);
    const [weeklySvg,hourly]=get("weekly-charts").children[0].children[1].children;
    const dollarTicks=(svg:Element)=>svg.children.filter(n=>n.attrs.x==="80").map(n=>Number(n.textContent.slice(1)));
    expect(dollarTicks(weeklySvg).at(-1)).toBe(150);
    expect(dollarTicks(hourly)).toEqual(dollarTicks(weeklySvg).map(n=>n/10));
    expect(get("weekly-charts").children[0].children[0].children[2].children[0].textContent).toContain("$30.00 used");
    expect(get("weekly-charts").children[0].children[0].children[2].children[1].textContent).toContain("2026-12-07 23:59 UTC");
    const arrows=()=>get("weekly-charts").children[0].children[1].children[0].children.flatMap(n=>n.children.map(c=>c.textContent)).filter(t=>t==="←"||t==="→");
    expect(arrows()).toEqual(["←"]);
    const paceLine=()=>get("weekly-charts").children[0].children[1].children[0].children.find(n=>n.attrs.stroke==="var(--destructive)")!.attrs;
    expect(Number(paceLine().y1)).toBeCloseTo(250-225*6/7);
    expect(Number(paceLine().y2)).toBe(25);
    const early=points.filter(p=>p.kind==="weekly").map(p=>({...p,startAt:"2026-12-04T12:00:00Z",endAt:"2026-12-11T12:00:00Z",observedAt:"2026-12-04T12:01:00Z"}));
    renderWeekly([...points,...early],[{authIndex:"a",timestamp:"2026-12-01T00:30:00Z",cost:{usd:30}}],reset-7*86400000,reset);
    expect(paceLine()).toMatchObject({x1:"90",x2:"533",y1:"250",y2:"137.5"});
    expect(arrows()).toEqual(["→"]);
    const nextWeek=points.filter(p=>p.kind==="weekly").map(p=>({...p,startAt:new Date(reset).toISOString(),endAt:"2026-12-15T00:00:00Z",observedAt:p.observedAt.replace("12-01","12-08")}));
    renderWeekly([...points,...nextWeek,...nextWeek.map(p=>({...p,authIndex:"z",accountName:"Zulu"}))],[],reset-86400000,reset+86400000);
    expect(titles("weekly-charts")).toEqual(["Alpha","Zulu"]);
    expect(weeklyPaths().sort()).toEqual(["M533 250H976","M90 250H533"]);
    renderWeekly(points,[],reset,Infinity);
    expect(get("weekly-charts").children[0].textContent).toContain("No weekly quota windows");
    const pan=renderWeekly(points,[{authIndex:"a",timestamp:"2026-12-01T00:30:00Z",cost:{usd:30,parts:{output:20,input:6,cache:4}}}],reset,reset+86400000);
    expect(get("weekly-charts").children[0].textContent).toContain("No weekly quota windows");
    pan(reset-7*86400000,reset,true);
    const restored=get("weekly-charts").children[0].children[1].children[1];
    const marker=restored.children.flatMap(g=>g.children).find(n=>n.attrs.points);
    expect(marker?.attrs.points.split(" ").map(Number)).toEqual([expect.any(Number),44,expect.any(Number),39,expect.any(Number),44]);

    const axes=["quota-charts","value-charts"].flatMap(id=>get(id).children.map(panel=>
      panel.children[1].children[0].children.filter(node=>node.attrs.y==="279")
        .map(node=>[node.textContent,node.attrs.x])));
    expect(axes[0][0]).toEqual(["11-30","90"]);
    expect(axes[0].at(-1)).toEqual(["01-04","976"]);
    for(const axis of axes)expect(axis).toEqual(axes[0]);
    // The same monthly window overlaps both selections. Only the viewport changes.
    const monthly=points.filter(p=>p.kind==="monthly"&&p.authIndex==="a");
    const costs=[{authIndex:"a",timestamp:"2026-12-01T00:30:00Z",cost:{usd:30}}];
    const plot=(id:string)=>get(id).children[0].children[1].children[0].children;
    const labels=(id:string)=>plot(id).filter(node=>node.attrs.y==="279").map(node=>node.textContent);
    renderValue(monthly,costs,choices,Date.parse("2026-12-01"),Date.parse("2027-01-01"));
    expect(labels("value-charts")[0]).toBe("12-01");
    expect(labels("value-charts").at(-1)).toBe("12-31 23:59");
    const from=Date.parse("2026-12-01T00:36:32Z"),to=from+86400000;
    renderValue(monthly,costs,choices,from,to);
    renderQuota({points:monthly},choices,from,to);
    const times=labels("value-charts");
    expect(times[0]).toBe("12-01 00:36");
    expect(times.at(-1)).toBe("12-02 00:36");
    expect(labels("quota-charts")).toEqual(times);
    const segment=plot("value-charts").find(node=>node.attrs["aria-label"])!;
    expect(segment.attrs["aria-label"]).toContain("$150.00");
    expect(segment.children.find(node=>node.attrs.cx)?.attrs.cx).toBe("533");
    expect(segment.children.find(node=>node.attrs.x1)?.attrs).toMatchObject({x1:"90",x2:"976"});
    const ideal=plot("quota-charts").filter(node=>node.attrs.stroke==="var(--destructive)");
    expect(ideal[0].attrs.x1).toBe("90");
    expect(Number(ideal[0].attrs.y1)).toBeGreaterThan(18);
    expect(ideal.at(-1)?.attrs.x2).toBe("976");
    get("v-kind").value="5-hour";
    renderValue(points,[],choices);
    const filtered=get("value-charts").children[0].children[1].children[0];
    expect(filtered.children.filter(node=>node.attrs.y==="279").map(node=>node.textContent))
      .toEqual(["12-01 00:00","12-01 01:00","12-01 02:00","12-01 03:00","12-01 04:00","12-01 05:00"]);

    const weekly=points.filter(p=>p.kind==="weekly");
    const full={...weekly[0],startAt:"2026-12-02T00:00:00Z",observedAt:"2026-12-02T00:00:00Z",endAt:"2026-12-09T00:00:00Z",usedPercent:0,remainingPercent:100};
    renderQuota({points:[...weekly,full]},choices,-Infinity,Date.parse(full.observedAt));
    expect(get("quota-charts").children[0].children[0].children[1].textContent).toBe("2 observations · UTC");
    expect(get("windows").children[0].children[8].textContent).toBe("Early · 2026-12-01 01:00:00 – 2026-12-02 00:00:00");
  }finally{if(original)(globalThis as any).document=original;else delete (globalThis as any).document;}
});

test("Through filters preserve hidden successor resets for estimates and chart boundaries",async()=>{
  const assets=await buildAssets();
  class Element {
    value="";textContent="";dataset={};style={};attrs:Record<string,string>={};children:Element[]=[];hidden=false;
    get options(){return this.children;}append(...children:Element[]){this.children.push(...children);}
    replaceChildren(...children:Element[]){this.children=children;}contains(){return false;}
    setAttribute(key:string,value:string){this.attrs[key]=value;}removeAttribute(){}
  }
  const point=(startAt:string,observedAt:string,usedPercent:number)=>({authIndex:"one",accountName:"Account",kind:"5-hour",scope:"main",durationSeconds:18000,startAt,endAt:new Date(Date.parse(startAt)+18000000).toISOString(),observedAt,usedPercent,remainingPercent:100-usedPercent});
  const points=[point("2026-12-11T23:30:00Z","2026-12-11T23:40:00Z",0),point("2026-12-11T23:30:00Z","2026-12-12T01:00:00Z",20),point("2026-12-12T00:30:00Z","2026-12-12T00:40:00Z",0),point("2026-12-12T00:30:00Z","2026-12-12T01:10:00Z",20)];
  const job={enabled:false,running:false,stale:false,lastSuccess:null,lastError:null,nextAttempt:null};
  for(const through of ["","2026-12-11"]){
    const nodes=new Map<string,Element>();const get=(id:string)=>{if(!nodes.has(id))nodes.set(id,new Element());return nodes.get(id)!;};
    get("v-through").value=through;
    new Script(assets["/app.js"].body).runInNewContext({
      Date:class extends Date {static now(){return Date.parse("2026-12-13");}},document:{getElementById:get,createElement:()=>new Element(),createElementNS:()=>new Element(),documentElement:new Element(),activeElement:null},location:{pathname:"/value"},window:{addEventListener(){}},
      localStorage:{getItem(){return null;},setItem(){}},matchMedia:()=>({matches:false}),URLSearchParams,AbortController,
      async fetch(path:string){return {ok:true,async json(){
        if(path.includes("quota/history"))return snapshot(points);
        if(path.includes("usage/costs"))return snapshot([{authIndex:"one",timestamp:"2026-12-12T00:50:00Z",cost:{usd:10}}]);
        return {usage:job,quota:job,accounts:[],history:{lastError:null}};
      }};},setInterval(){},
    });
    await Bun.sleep(0);
    expect(get("message").textContent).toBe("");
    const rows=get("value-windows").children;
    expect(rows).toHaveLength(through?1:2);
    expect(rows.at(-1)!.children[4].textContent).toBe("Unestimated");
    const ranges=get("value-charts").children[0].children[1].children[0].children.filter(child=>child.attrs["aria-label"]);
    expect(ranges[0].attrs["aria-label"]).toContain("2026-12-12 00:30:00 UTC");
  }
});

function snapshot(rows:any[]){return {cursor:"first",reset:true,deleted:[],rows:rows.map((row,id)=>({...row,id}))};}

test("polling pauses while hidden, cancels pending work and resumes without overlap",async()=>{
  const assets=await buildAssets();
  const events:Record<string,()=>void>={},signals:AbortSignal[]=[];
  const listen=(name:string,handler:()=>void)=>{events[name]=handler;};
  const get=()=>({value:"",dataset:{},append(){},setAttribute(){},removeAttribute(){}});
  const document={hidden:true,addEventListener:listen,getElementById:get,createElement:get,documentElement:get()};
  new Script(assets["/app.js"].body).runInNewContext({
    document,location:{pathname:"/quota"},window:{addEventListener:listen},
    localStorage:{getItem(){return null;},setItem(){}},matchMedia:()=>({matches:false}),URLSearchParams,AbortController,
    fetch(_path:string,init:any){signals.push(init.signal);return new Promise(()=>{});},
    setInterval(callback:()=>void,delay:number){expect(delay).toBe(60000);events.tick=callback;},
  });
  events.tick();events.online();expect(signals).toHaveLength(0);
  document.hidden=false;events.visibilitychange();events.tick();events.online();
  expect(signals).toHaveLength(2);
  document.hidden=true;events.visibilitychange();events.tick();
  expect(signals.every(signal=>signal.aborted)).toBe(true);
  document.hidden=false;events.visibilitychange();expect(signals).toHaveLength(4);
});
