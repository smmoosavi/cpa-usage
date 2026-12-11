import {expect,test} from "bun:test";
import {mkdtemp,readdir,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {buildArtifact} from "../scripts/build";

test("single-file artifact runs with only Bun, data, and .env; serves embedded UI and shuts down cleanly",async()=>{
  const root=await mkdtemp(join(tmpdir(),"cpa-artifact-"));let child:ReturnType<typeof Bun.spawn>|null=null;
  let requests=0;
  const upstream=Bun.serve({hostname:"127.0.0.1",port:0,fetch(request){
    if(request.headers.get("authorization")!=="Bearer artifact-password")return new Response("Bad credentials",{status:401});
    if(new URL(request.url).pathname.endsWith("credentials"))return Response.json({files:[]});
    requests++;if(requests===1)return new Response("Unavailable",{status:503});
    return new Response(requests===2?'[ { "model":"live", "tokens":{"total_tokens":7} } ]\n':"[]");
  }});
  const reserve=Bun.serve({hostname:"127.0.0.1",port:0,fetch(){return new Response();}}),port=reserve.port!;reserve.stop(true);
  try{
    await buildArtifact(join(root,"cpa-usage"));
    await Bun.write(join(root,".env"),`PORT=${port}\nCPA_MANAGEMENT_URL=${upstream.url.href.replace(/\/$/,"")}\nMANAGEMENT_PASSWORD=artifact-password\nCPA_USAGE_INTERVAL_MS=20\n`);
    await Bun.write(join(root,"data","usage","history.json"),'[{"model":"legacy","api_key":"NEVER_EXPOSE","tokens":{"total_tokens":3}}]');
    expect((await readdir(root)).sort()).toEqual([".env","cpa-usage","data"]);
    child=Bun.spawn([process.execPath,join(root,"cpa-usage")],{cwd:root,env:{PATH:process.env.PATH??""},stdout:"ignore",stderr:"pipe"});
    const base=`http://127.0.0.1:${port}`;
    const deadline=Date.now()+10000;let summary:any;
    while(Date.now()<deadline){try{summary=await(await fetch(base+"/api/usage/summary")).json();if(summary.totals.requests>=2)break;}catch{}await Bun.sleep(20);}
    expect(summary?.totals).toMatchObject({requests:2,total:10});
    expect(await(await fetch(base+"/usage")).text()).toContain('src="/app.js"');
    expect((await fetch(base+"/quota")).status).toBe(200);
    expect((await fetch(base+"/app.css")).headers.get("content-type")).toContain("text/css");
    expect(await(await fetch(base+"/app.js")).text()).toContain("api/usage/summary");
    expect(await(await fetch(base+"/api/usage/requests")).text()).not.toContain("NEVER_EXPOSE");
    expect((await fetch(base+"/.env")).status).toBe(404);
    await Bun.sleep(60);expect((await readdir(join(root,"data","usage")))).toHaveLength(2);
    child.kill("SIGTERM");expect(await child.exited).toBe(0);child=null;
  }finally{if(child){child.kill();await child.exited;}upstream.stop(true);await rm(root,{recursive:true,force:true});}
},15000);
