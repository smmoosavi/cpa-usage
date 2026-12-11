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
