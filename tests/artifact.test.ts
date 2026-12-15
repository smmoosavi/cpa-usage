import {expect,test} from "bun:test";
import {chmod,mkdir,mkdtemp,readdir,rm,symlink} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {buildArtifact} from "../scripts/build";
import {buildVersion,version} from "../scripts/version";
import {serviceUnit} from "../src/service";

test("only GitHub Actions tag builds use the tag name",()=>{
  const tag={GITHUB_REF_TYPE:"tag",GITHUB_REF_NAME:"v1.2.3-beta.1"};
  expect(buildVersion({...tag,GITHUB_ACTIONS:"true"})).toBe(tag.GITHUB_REF_NAME);
  const local=buildVersion(tag);
  expect(local).toMatch(/^dev-[a-f0-9]+$/);
  expect(buildVersion({GITHUB_ACTIONS:"true",GITHUB_REF_TYPE:"branch",GITHUB_REF_NAME:"main"})).toBe(local);
});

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
    const artifact=await buildArtifact(join(root,"cpa-usage"));
    const result=Bun.spawnSync([artifact,"--version"],{cwd:root,env:{PATH:process.env.PATH,PORT:"invalid",LOG_LEVEL:"error"}});
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toBe(version+"\n");
    expect(result.stderr.toString()).toBe("");
    await Bun.write(join(root,".env"),`PRICING=false\nPORT=${port}\nCPA_MANAGEMENT_URL=${upstream.url.href.replace(/\/$/,"")}\nMANAGEMENT_PASSWORD=artifact-password\nCPA_USAGE_INTERVAL_MS=20\n`);
    await Bun.write(join(root,"data","usage","history.json"),'[{"model":"legacy","api_key":"NEVER_EXPOSE","tokens":{"total_tokens":3}}]');
    expect((await readdir(root)).sort()).toEqual([".env","cpa-usage","data"]);
    child=Bun.spawn([process.execPath,join(root,"cpa-usage")],{cwd:root,env:{PATH:process.env.PATH??""},stdout:"ignore",stderr:"pipe"});
    const base=`http://127.0.0.1:${port}`;
    const deadline=Date.now()+10000;let summary:any;
    while(Date.now()<deadline){try{summary=await(await fetch(base+"/api/usage/summary")).json();if(summary.totals.requests>=2)break;}catch{}await Bun.sleep(20);}
    expect(summary?.totals).toMatchObject({requests:2,total:10});
    const html=await(await fetch(base+"/usage")).text();
    expect(html).toContain('src="/app.js"');
    expect(html).toContain("CPA usage "+Bun.escapeHTML(version));
    expect((await fetch(base+"/quota")).status).toBe(200);
    expect((await fetch(base+"/app.css")).headers.get("content-type")).toContain("text/css");
    expect(await(await fetch(base+"/app.js")).text()).toContain("api/usage/summary");
    expect(await(await fetch(base+"/api/usage/requests")).text()).not.toContain("NEVER_EXPOSE");
    expect((await fetch(base+"/.env")).status).toBe(404);
    await Bun.sleep(60);expect((await readdir(join(root,"data","usage")))).toHaveLength(2);
    child.kill("SIGTERM");expect(await child.exited).toBe(0);child=null;
  }finally{if(child){child.kill();await child.exited;}upstream.stop(true);await rm(root,{recursive:true,force:true});}
},15000);

test("service commands install a user unit and route controls without starting collectors",async()=>{
  const root=await mkdtemp(join(tmpdir(),"cpa-service-"));
  try{
    const directory=join(root,"app space % $"),artifact=await buildArtifact(join(directory,"cpa-usage"));
    const config=join(root,"config"),log=join(root,"commands"),bin=join(root,"bin");
    await Bun.write(join(directory,".env"),"PORT=invalid\n");
    await Bun.write(join(bin,"systemctl"),'#!/bin/sh\nprintf "%s\\n" "$@" >> "$SERVICE_TEST_LOG"\n');
    await chmod(join(bin,"systemctl"),0o755);
    const run=async(args:string[])=>{
      const child=Bun.spawn([process.execPath,artifact,"service",...args],{cwd:root,env:{PATH:bin+":"+process.env.PATH,XDG_CONFIG_HOME:config,SERVICE_TEST_LOG:log},stdout:"pipe",stderr:"pipe"});
      const [stdout,stderr,code]=await Promise.all([new Response(child.stdout).text(),new Response(child.stderr).text(),child.exited]);
      return {stdout,stderr,code};
    };
    expect(await run(["info"])).toMatchObject({code:0,stderr:""});
    expect((await run(["info"])).stdout).toContain("Installed: no");
    expect(await Bun.file(log).exists()).toBe(false);
    expect(await run(["install"])).toMatchObject({code:0,stderr:""});
    const path=join(config,"systemd/user/cpa-usage.service"),unit=await Bun.file(path).text();
    expect(unit).toContain('WorkingDirectory='+directory.replace(/%/g,"%%")+'/.\n');
    expect(unit).toContain("app space %% $");
    expect(unit).toContain("ExecStart=:");
    expect(unit).not.toContain('"--collect"');expect(unit).not.toContain('"--no-collect"');
    expect(unit).toContain("WantedBy=default.target");
    expect(unit).not.toContain("User=");
    expect((await run(["info"])).stdout).toContain(path);
    for(const action of ["status","start","stop","restart","enable","disable"]){
      expect(await run([action])).toMatchObject({code:0,stderr:""});
    }
    expect(await Bun.file(log).text()).toBe("--user\ndaemon-reload\n"+["status","start","stop","restart","enable","disable"].map(action=>`--user\n${action}\ncpa-usage.service\n`).join(""));
    for(const flags of [["--no-collect"],["--collect"],["--collect=false","--no-collect=false"]]){
      expect((await run(["install",...flags])).code).toBe(0);
      expect(await Bun.file(path).text()).toContain(flags.map(flag=>'"'+flag+'"').join(" "));
    }
    const installed=await Bun.file(path).text();
    for(const args of [[],["bad"],["start","--bad"],["install","--bad"],["install","--collect=invalid"]]){
      const result=await run(args);expect(result.code).toBe(2);expect(result.stderr).toContain("Usage: cpa-usage service");
    }
    expect(await Bun.file(path).text()).toBe(installed);
    expect((await run(["--help"])).stdout).toContain("Usage: cpa-usage service");
    expect((await readdir(directory)).sort()).toEqual([".env","cpa-usage"]);
    await Bun.write(join(bin,"systemctl"),'#!/bin/sh\nexit 3\n');
    expect((await run(["status"])).code).toBe(3);
    for(const failed of ["stop","disable"]){
      await Bun.write(join(bin,"systemctl"),`#!/bin/sh\nprintf "%s\\n" "$@" >> "$SERVICE_TEST_LOG"\nif [ "$2" = "${failed}" ]; then exit 3; fi\n`);
      await Bun.write(log,"");
      expect((await run(["uninstall"])).code).toBe(3);
      expect(await Bun.file(path).text()).toBe(installed);
      expect(await Bun.file(log).text()).toBe("--user\nstop\ncpa-usage.service\n"+(failed==="disable"?"--user\ndisable\ncpa-usage.service\n":""));
    }
    await Bun.write(join(directory,"data","keep.json"),'[1]');
    await Bun.write(join(bin,"systemctl"),'#!/bin/sh\nprintf "%s\\n" "$@" >> "$SERVICE_TEST_LOG"\n');
    await Bun.write(log,"");
    expect((await run(["uninstall"])).code).toBe(0);
    expect(await Bun.file(path).exists()).toBe(false);
    expect(await Bun.file(log).text()).toBe("--user\nstop\ncpa-usage.service\n--user\ndisable\ncpa-usage.service\n--user\ndaemon-reload\n");
    expect(await Bun.file(artifact).exists()).toBe(true);
    expect(await Bun.file(join(directory,".env")).text()).toBe("PORT=invalid\n");
    expect(await Bun.file(join(directory,"data","keep.json")).text()).toBe('[1]');
    expect((await run(["uninstall"])).code).toBe(0);
    expect(await Bun.file(log).text()).toBe("--user\nstop\ncpa-usage.service\n--user\ndisable\ncpa-usage.service\n--user\ndaemon-reload\n");
  }finally{await rm(root,{recursive:true,force:true});}
},15000);

test("service unit escapes systemd paths and rejects line injection",()=>{
  const unit=serviceUnit('/tmp/a"b\\c%','$app',"/bun");
  expect(unit).toContain('WorkingDirectory=/tmp/a"b\\c%%/.\n');
  expect(unit).toContain('"$app"');
  expect(()=>serviceUnit("/tmp/\nExecStart=bad","/app","/bun")).toThrow("newlines");
});

test.skipIf(!Bun.which("systemd-analyze"))("systemd accepts generated units with spaces, percent and dollar paths",async()=>{
  const root=await mkdtemp(join(tmpdir(),"cpa-unit-"));
  try{
    const directory=join(root,"app directory $ %\\"),bun=join(root,"bin $ % bun"),app=join(directory,"app $ %.js"),path=join(root,"cpa-usage.service");
    await mkdir(directory);
    await symlink(process.execPath,bun);await Bun.write(app,"");
    await Bun.write(path,serviceUnit(directory,app,bun,["--no-collect"]));
    const child=Bun.spawn(["systemd-analyze","verify",path],{stdout:"pipe",stderr:"pipe"});
    const stderr=await new Response(child.stderr).text();
    expect(stderr).toBe("");expect(await child.exited).toBe(0);
  }finally{await rm(root,{recursive:true,force:true});}
});

test("built app honors collection environment flags and CLI overrides without polling in report-only mode",async()=>{
  const root=await mkdtemp(join(tmpdir(),"cpa-artifact-mode-"));let child:ReturnType<typeof Bun.spawn>|null=null;
  let usage=0,quota=0;
  const upstream=Bun.serve({hostname:"127.0.0.1",port:0,fetch(request){
    if(new URL(request.url).pathname.endsWith("credentials")){quota++;return Response.json({files:[]});}
    usage++;return new Response("[]");
  }});
  try{
    const artifact=await buildArtifact(join(root,"cpa-usage"));
    for(const [index,entry]of [
      {env:"COLLECT=true",args:["--no-collect"],enabled:false},
      {env:"NO_COLLECT=true",args:[],enabled:false},
      {env:"COLLECT=false",args:["--collect"],enabled:true},
      {env:"NO_COLLECT=false",args:[],enabled:true},
    ].entries()){
      usage=0;quota=0;
      const directory=join(root,String(index));
      const reserve=Bun.serve({hostname:"127.0.0.1",port:0,fetch(){return new Response();}}),port=reserve.port!;reserve.stop(true);
      await Bun.write(join(directory,"cpa-usage"),Bun.file(artifact));
      await Bun.write(join(directory,".env"),`${entry.env}\nPRICING=false\nPORT=${port}\nCPA_MANAGEMENT_URL=${upstream.url.href.replace(/\/$/,"")}\nMANAGEMENT_PASSWORD=test\nCPA_USAGE_INTERVAL_MS=10\n`);
      await Bun.write(join(directory,"data","usage","history.json"),'[{"model":"local","tokens":{"total_tokens":11}}]');
      child=Bun.spawn([process.execPath,join(directory,"cpa-usage"),...entry.args],{cwd:directory,env:{PATH:process.env.PATH??""},stdout:"ignore",stderr:"pipe"});
      const deadline=Date.now()+5000;let status:any;
      while(Date.now()<deadline){try{status=await(await fetch(`http://127.0.0.1:${port}/api/status`)).json();if(status.history.lastSuccess&&(!entry.enabled||usage&&quota))break;}catch{}await Bun.sleep(10);}
      expect(status?.collectionEnabled).toBe(entry.enabled);
      expect((await(await fetch(`http://127.0.0.1:${port}/api/usage/summary`)).json()).totals.total).toBe(11);
      await Bun.sleep(40);
      if(entry.enabled){expect(usage).toBeGreaterThan(0);expect(quota).toBeGreaterThan(0);}
      else{expect(usage).toBe(0);expect(quota).toBe(0);expect(status.usage.lastAttempt).toBeNull();expect(status.quota.lastAttempt).toBeNull();}
      child.kill("SIGTERM");expect(await child.exited).toBe(0);child=null;
    }
  }finally{if(child){child.kill();await child.exited;}upstream.stop(true);await rm(root,{recursive:true,force:true});}
},15000);

test("compose init creates a portable template beside the app and preserves existing files",async()=>{
  const root=await mkdtemp(join(tmpdir(),"cpa-compose-"));
  try{
    const directory=join(root,"app space"),artifact=await buildArtifact(join(directory,"cpa-usage"));
    await Bun.write(join(directory,".env"),"PORT=invalid\n");
    const run=async(args:string[])=>{
      const child=Bun.spawn([process.execPath,artifact,"compose",...args],{cwd:root,env:{PATH:process.env.PATH??""},stdout:"pipe",stderr:"pipe"});
      const [stdout,stderr,code]=await Promise.all([new Response(child.stdout).text(),new Response(child.stderr).text(),child.exited]);
      return {stdout,stderr,code};
    };
    for(const args of [[],["bad"],["init","--bad"]]){
      const result=await run(args);expect(result.code).toBe(2);expect(result.stderr).toContain("Usage: cpa-usage compose init");
    }
    expect(await Bun.file(join(directory,"compose.yaml")).exists()).toBe(false);
    expect((await run(["--help"])).stdout).toContain("HOST_UID");
    const result=await run(["init"]);
    expect(result.code).toBe(0);expect(result.stderr).toBe("");
    expect(result.stdout).toContain('"$(id -u)" "$(id -g)" >> .env');
    const path=join(directory,"compose.yaml"),content=await Bun.file(path).text();
    const service=(Bun.YAML.parse(content) as any).services["cpa-usage"];
    expect(service).toMatchObject({image:"oven/bun:1.4.4",user:"${HOST_UID:?Set HOST_UID in .env}:${HOST_GID:?Set HOST_GID in .env}",working_dir:"/app",command:["bun","/app/cpa-usage"],network_mode:"host",restart:"unless-stopped",stop_grace_period:"45s",volumes:["./cpa-usage:/app/cpa-usage:ro","./.env:/app/.env:ro","./data:/app/data"]});
    const repeated=await run(["init"]);expect(repeated.code).toBe(1);expect(repeated.stderr).toContain("File left unchanged");
    expect(await Bun.file(path).text()).toBe(content);
    expect(await Bun.file(join(directory,".env")).text()).toBe("PORT=invalid\n");
    expect((await readdir(directory)).sort()).toEqual([".env","compose.yaml","cpa-usage"]);
    expect((await readdir(root)).sort()).toEqual(["app space"]);
  }finally{await rm(root,{recursive:true,force:true});}
},15000);

test("CLI help and invalid arguments print usage without source excerpts or stack traces",async()=>{
  const root=await mkdtemp(join(tmpdir(),"cpa-cli-help-"));
  try{
    const artifact=await buildArtifact(join(root,"cpa-usage"));
    // Help must work without valid configuration or a CPA connection.
    await Bun.write(join(root,".env"),"PORT=invalid\n");
    for(const entry of [
      {args:["--help"],code:0,message:null},
      {args:["-h"],code:0,message:null},
      {args:["--bad-argv"],code:2,message:"Unknown argument: --bad-argv"},
      {args:["--collect=invalid"],code:2,message:"--collect must be"},
      {args:[],code:2,message:"PORT must be"},
    ]){
      const child=Bun.spawn([artifact,...entry.args],{cwd:root,env:{PATH:process.env.PATH??""},stdout:"pipe",stderr:"pipe"});
      const [stdout,stderr,code]=await Promise.all([new Response(child.stdout).text(),new Response(child.stderr).text(),child.exited]);
      expect(code).toBe(entry.code);
      if(entry.message){expect(stderr).toContain(entry.message);expect(stdout).toBe("");}
      else{expect(stderr).toBe("");expect(stdout).toContain("--no-collect");}
      expect(stdout+stderr).toContain("Usage: cpa-usage [options]");
      expect(stdout+stderr).not.toContain("Error:");
      expect(stdout+stderr).not.toMatch(/\n\s+at\s/);
      expect(stdout+stderr).not.toContain("startServer");
      expect((await readdir(root)).sort()).toEqual([".env","cpa-usage"]);
    }
  }finally{await rm(root,{recursive:true,force:true});}
},15000);
