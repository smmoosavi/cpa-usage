import {expect,test} from "bun:test";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createHandler} from "../src/api/handler";
import {Reports} from "../src/api/reports";
import {Store} from "../src/storage/store";
import {reportReader} from "../src/web/reports";

test("incremental reports match fresh queries through edits, missed updates, navigation and restart",async()=>{
  const directory=await mkdtemp(join(tmpdir(),"cpa-reports-"));
  const store=await Store.open(directory);
  const makeHandler=()=>createHandler(store,{} as any);
  let handle=makeHandler();
  const server=Bun.serve({hostname:"127.0.0.1",port:0,fetch:request=>handle(request)});
  try{
    const row=(i:number)=>({
      timestamp:new Date(Date.UTC(2026,1,1,0,i*10)).toISOString(),
      model:"model-"+i%3,session_id:"session-"+i%4,tokens:{total_tokens:i},
    });
    const records=Array.from({length:120},(_,i)=>row(i));
    await store.save("usage",JSON.stringify(records));
    const edit=async(rows:unknown[])=>{
      await writeFile(join(directory,"usage","edit.json"),JSON.stringify(rows));
      await store.indexFile("usage","edit.json");
    };
    const signal=new AbortController().signal;
    const readers=[reportReader(),reportReader(),reportReader()];
    const check=async(filter="",sessionFilter="")=>{
      const paths=["summary"+filter,"requests"+filter,"sessions"+sessionFilter];
      for(const [i,path] of paths.entries()){
        const url=new URL("/api/usage/"+path,server.url).href;
        const actual=await readers[i](url,signal);
        expect(actual).toEqual(await (await fetch(url)).json());
        expect(await readers[i](url,signal)).toBe(actual);
      }
    };
    await check();
    const duplicate={...row(120),model:"temporary"};
    await edit([duplicate,duplicate,row(1),{...row(110),session_id:null}]);
    await check();
    await edit([{...row(121),model:"intermediate"}]);
    await edit([row(4),{...row(122),failed:true}]);
    await check();
    await edit([]);
    await check("?model=model-1","?date=2026-02-01&timeZone=America/New_York");
    await check("?offset=50","?date=2026-02-01");
    await check("?status=failed","?date=2026-02-02");
    await check();
    handle=makeHandler();
    await edit([row(150)]);
    await check();
  }finally{await server.stop(true);store.close();await rm(directory,{recursive:true,force:true});}
});

test("report deltas reuse ordered rows and fall back after baseline eviction",()=>{
  const cache=new Reports();
  const rows=Array.from({length:50},(_,id)=>({id,model:"example"}));
  const first=cache.read("requests",{rows,total:50},null)!;
  const next=cache.read("requests",{rows:[{id:50},...rows.slice(0,49)],total:51},first.cursor)!;
  expect(next.patch?.lists.rows).toEqual([{id:50},[0,49]]);
  expect(cache.read("requests",{rows,total:50},first.cursor)).toBeNull();
  for(let i=0;i<50;i++)cache.read("summary",{total:i},null);
  expect(cache.read("requests",{rows,total:51},first.cursor)?.data).toEqual({rows,total:51});
});
