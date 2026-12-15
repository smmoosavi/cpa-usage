import {expect,test} from "bun:test";
import {Script} from "node:vm";
import {buildAssets} from "../scripts/assets";
import {presetRange} from "../src/web/date-range";

test("UTC presets include today, start weeks on Monday and handle leap days",()=>{
  const now=Date.parse("2024-03-03T19:45:00Z");
  for(const [name,first,end] of [
    ["Today","03-03","03-04"],["Yesterday","03-02","03-03"],
    ["Last 3 days","03-01","03-04"],["Last 7 days","02-26","03-04"],["This week","02-26","03-04"],
    ["Last week","02-19","02-26"],["Last 2 weeks","02-19","03-04"],
    ["Last 4 weeks","02-05","03-04"],["Last 30 days","02-03","03-04"],
    ["This month","03-01","04-01"],["Last month","02-01","03-01"],
  ] as const){
    expect(presetRange(name,now)).toEqual({from:Date.parse("2024-"+first),to:Date.parse("2024-"+end)});
  }
  expect(presetRange("Last month",Date.parse("2026-01-03"))).toEqual({from:Date.parse("2025-12-01"),to:Date.parse("2026-01-01")});
});

test("range buttons send exact intervals, roll on refresh and preserve length when shifted",async()=>{
  const assets=await buildAssets();
  const element=()=>({value:"",dataset:{},children:[] as any[],append(...items:any[]){this.children.push(...items);},setAttribute(){},removeAttribute(){}});
  const nodes=new Map<string,any>();
  const get=(id:string)=>{if(!nodes.has(id))nodes.set(id,element());return nodes.get(id);};
  let now=Date.parse("2024-03-03T19:45:00Z");
  let query=new URLSearchParams(),summary=new URLSearchParams();
  const storage=new Map<string,string>();
  const script=new Script(assets["/app.js"].body);
  function load(){
    nodes.clear();
    script.runInNewContext({
      document:{getElementById:get,createElement:element,documentElement:{dataset:{}}},location:{pathname:"/usage"},window:{addEventListener(){}},
      localStorage:{getItem:(key:string)=>storage.get(key),setItem:(key:string,value:string)=>storage.set(key,value)},matchMedia:()=>({matches:false}),URLSearchParams,AbortController,
      Date:class extends Date {static now(){return now;}},setInterval(){},
      fetch(path:string){
        if(path.includes("/usage/requests"))query=new URLSearchParams(path.split("?")[1]);
        if(path.includes("/usage/summary"))summary=new URLSearchParams(path.split("?")[1]);
        return new Promise(()=>{});
      },
    });
  }
  load();
  const controls=get("ranges").children;
  const [prev,next]=controls[0].children;
  const click=(label:string)=>controls.find((item:any)=>item.textContent===label).onclick();
  const bounds=()=>["from","to"].map(key=>Date.parse(query.get(key)!));
  const day=86400000;
  const more=controls.at(-2);
  const select=(value:string)=>{more.value=value;more.onchange();};
  expect(controls.slice(1,-2)).toHaveLength(8);
  expect(more.children.map((item:any)=>item.textContent)).toEqual(["More","Last 3 days","Last 2 weeks","Last 4 weeks","Last month","Last 90 days","All time"]);
  expect(bounds()).toEqual([Date.parse("2024-02-26"),Date.parse("2024-03-04")]);
  expect(prev.disabled).toBe(false);
  get("next").onclick();
  click("Last 24h");
  expect(query.get("offset")).toBe("0");
  expect(bounds()).toEqual([now-day,now]);
  now+=10000;
  get("refresh").onclick();
  expect(bounds()).toEqual([now-day,now]);
  prev.onclick();
  expect(bounds()).toEqual([now-2*day,now-day]);
  next.onclick();
  expect(bounds()).toEqual([now-day,now]);
  select("Last month");
  next.onclick();
  expect(bounds()).toEqual([Date.parse("2024-03-01"),Date.parse("2024-03-30")]);
  get("from").value="2024-03-27";get("from").onchange();
  prev.onclick();
  expect(bounds()).toEqual([Date.parse("2024-03-24"),Date.parse("2024-03-27")]);
  load();
  expect(bounds()).toEqual([Date.parse("2024-03-24"),Date.parse("2024-03-27")]);
  expect(get("q-from").value).toBe("2024-02-26");
  const restored=get("ranges").children.at(-2);
  restored.value="Last 90 days";restored.onchange();
  now+=day;
  load();
  expect(bounds()).toEqual([Date.parse("2024-03-05")-90*day,Date.parse("2024-03-05")]);
  const menu=get("ranges").children.at(-2);
  expect(menu.value).toBe("Last 90 days");
  menu.value="All time";menu.onchange();
  expect(query.has("from")||query.has("to")).toBe(false);
  expect(get("ranges").children[0].children[1].disabled).toBe(true);
  get("usage-reset").onclick();
  expect(bounds()).toEqual([Date.parse("2024-02-27"),Date.parse("2024-03-05")]);

  now=Date.parse("2024-03-10T12:00Z");
  get("ranges").children.find((node:any)=>node.textContent==="This week").onclick();
  expect(bounds()).toEqual([Date.parse("2024-03-04"),Date.parse("2024-03-11")]);
  get("week-start").value="6";get("week-start").onchange();
  expect(bounds()).toEqual([Date.parse("2024-03-09"),Date.parse("2024-03-16")]);
  get("time-mode").value="local";get("time-mode").onchange();
  const localWeek=[new Date(2024,2,9).getTime(),new Date(2024,2,16).getTime()];
  expect(bounds()).toEqual(localWeek);
  expect(summary.get("timeZone")).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  load();
  expect(get("week-start").value).toBe("6");
  expect(get("time-mode").value).toBe("local");
  expect(bounds()).toEqual(localWeek);
  get("ranges").children.find((node:any)=>node.textContent==="Today").onclick();
  expect(bounds()).toEqual([new Date(2024,2,10).getTime(),new Date(2024,2,11).getTime()]);
  get("ranges").children[0].children[1].onclick();
  expect(bounds()).toEqual([new Date(2024,2,11).getTime(),new Date(2024,2,12).getTime()]);
  get("time-mode").value="utc";get("time-mode").onchange();
  expect(bounds()).toEqual([Date.parse("2024-03-11"),Date.parse("2024-03-12")]);
  expect(summary.has("timeZone")).toBe(false);
});
