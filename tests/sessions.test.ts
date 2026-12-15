import { expect,test } from "bun:test";
import { mkdtemp,rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/storage/store";
import { createHandler } from "../src/api/handler";
import { groupSessions, packSessions } from "../src/web/sessions";
import { buildAssets } from "../scripts/assets";

test("session report respects UTC dates, retains relationships and omits raw identifiers",async()=>{
  const directory=await mkdtemp(join(tmpdir(),"cpa-sessions-"));
  const store=await Store.open(directory);
  try {
    const row={model:"test",session_id:"private-root",api_key:"secret",tokens:{total_tokens:12}};
    await store.save("usage",JSON.stringify([
      {...row,timestamp:"2026-12-13T01:00:00Z",failed:true},
      {...row,timestamp:"2026-12-13T00:00:00Z"},
      {...row,timestamp:"2026-12-13T00:30:00Z",session_id:"private-child",parent_session_id:"private-root"},
      {...row,timestamp:"2026-12-13T01:00:00Z",session_id:" "},
      {...row,timestamp:"2026-12-14T00:00:00Z"},
      {...row,timestamp:"unknown"}
    ]));
    const handle=createHandler(store,{} as any,await buildAssets());
    const get=(path:string)=>handle(new Request("http://localhost"+path));
    expect(await get("/sessions").text()).toContain('id="s-hours"');
    const api="/api/usage/sessions";
    expect(get(api+"?date=2026-02-30").status).toBe(400);
    const latest=await get(api).json();
    expect(latest.date).toBe("2026-12-14");
    expect(latest.events).toHaveLength(1);
    expect(latest.events[0].costUsd).toBeNull();
    const day=await get(api+"?date=2026-12-13").json();
    expect(JSON.stringify(day)).not.toMatch(/secret|private/);
    expect(day.missing).toBe(1);
    const groups=groupSessions(day.events);
    expect(groups).toHaveLength(2);
    expect(groups[0]).toMatchObject({id:latest.events[0].id,span:3600000,failures:1,count:2,tokens:24});
    expect(groups[1]).toMatchObject({parents:[groups[0].id],count:1});
    expect(store.sessions("2026-12-12").events).toEqual([]);
  } finally {store.close();await rm(directory,{recursive:true,force:true});}
});

test("hourly zoom counts distinct sessions and limits the timeline and expanded details",async()=>{
  const {bindSessions,renderSessions}=await import("../src/web/sessions");
  class Element {
    value="";textContent="";dataset={};style={};children:Element[]=[];hidden=false;
    classList={add(){}};
    onclick=()=>{};
    focused=false;scrolled=false;expanded=false;
    focus(){this.focused=true;}
    scrollIntoView(){this.scrolled=true;}
    querySelector(){return this.children.find(child=>child.expanded);}
    append(...children:Element[]){this.children.push(...children);}
    replaceChildren(...children:Element[]){this.children=children;}
    contains(){return false;}
    setAttribute(key:string,value:string){if(key==="aria-expanded")this.expanded=value==="true";}
  }
  const original=globalThis.document,nodes=new Map<string,Element>();
  function get(id:string){if(!nodes.has(id))nodes.set(id,new Element());return nodes.get(id)!;}
  (globalThis as any).document={getElementById:get,createElement:()=>new Element(),activeElement:null};
  try {
    bindSessions(()=>{});
    get("s-sort").value="latest";
    const date="2026-12-13",base=Date.parse(date);
    const event={id:"one",parent:null,model:"test",failed:false,tokens:10,costUsd:0.125,time:base};
    renderSessions({date,missing:1,events:[event,{...event,costUsd:null,time:base+1000},{...event,id:"two",time:base+3600000}]});
    expect(get("s-coverage").textContent).toContain("1 excluded");
    expect(get("s-packed-count").textContent).toBe("2 sessions in 1 row");
    expect(get("s-packed").children[1].children).toHaveLength(2);
    const bars=get("s-hours").children;
    expect(bars).toHaveLength(24);
    expect(bars[0].children[0].textContent).toBe("1");
    bars[0].onclick();
    expect(get("s-packed-count").textContent).toBe("1 session in 1 row");
    expect(get("s-summary").textContent).toContain("2 requests · 20 tokens");
    expect(get("s-lanes").children).toHaveLength(2);
    expect(get("s-lanes").children[1].children[4].textContent).toBe("$0.125*");
    get("s-lanes").children[1].onclick();
    expect(get("s-lanes").children[2].children[0].textContent).toBe("00:00:00 – 00:00:01 UTC");
    get("s-all").onclick();
    expect(get("s-summary").textContent).toContain("3 requests · 30 tokens");
    get("s-packed").children[1].children[0].onclick();
    expect(get("s-lanes").children[2]).toMatchObject({focused:true,scrolled:true,expanded:true});
    expect(get("s-lanes").children[3].children[0].textContent).toBe("00:00:00 – 00:00:01 UTC");
  } finally {(globalThis as any).document=original;}
});

test("compact rows reuse free space and separate overlapping spans and adjacent marks",()=>{
  const events=[["a",0],["b",10],["b",20],["c",27],["d",28],["a",50],["e",50],["f",58]] as const;
  const sessions=groupSessions(events.map(([id,time])=>({id,time,parent:null,model:"test",failed:false,tokens:1,costUsd:null})));
  const rows=packSessions(sessions,8);
  expect(rows.map(row=>row.map(s=>s.id))).toEqual([["a","f"],["b","d","e"],["c"]]);
  expect(packSessions([],8)).toEqual([]);
});

test("session API selects the latest local day and respects short and long DST days",async()=>{
  const directory=await mkdtemp(join(tmpdir(),"cpa-session-zone-"));
  const store=await Store.open(directory);
  try{
    const times=["2026-03-08T04:59Z","2026-03-08T05:00Z","2026-03-09T03:59Z","2026-03-09T04:00Z",
      "2026-11-01T04:00Z","2026-11-02T04:59Z"];
    await store.save("usage",JSON.stringify(times.map(timestamp=>({timestamp,model:"test",session_id:"one",tokens:{total_tokens:1}}))));
    const handle=createHandler(store,{} as any);
    const get=(query:string)=>handle(new Request("http://localhost/api/usage/sessions?timeZone="+query));
    expect(get("Bad/Zone").status).toBe(400);
    const spring=await get("America/New_York&date=2026-03-08").json();
    expect(spring.events.map((e:any)=>e.time)).toEqual(times.slice(1,3).map(Date.parse));
    const fall=await get("America/New_York").json();
    expect(fall.date).toBe("2026-11-01");
    expect(fall.events.map((e:any)=>e.time)).toEqual(times.slice(4).map(Date.parse));
  }finally{store.close();await rm(directory,{recursive:true,force:true});}
});
