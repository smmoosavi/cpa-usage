import { loadConfig, type Config } from "./config";
import { Store } from "./storage/store";
import { Collectors } from "./collectors/jobs";
import { createHandler, type Assets } from "./api/handler";

export async function startServer(config:Config=loadConfig(),assets:Assets={},startCollectors=config.collect) {
  const store=await Store.open(config.dataDirectory);
  const history={running:false,lastSuccess:null as string|null,lastError:null as string|null,warnings:[] as string[]};
  let historyTask:Promise<void>|null=null;
  const syncHistory=()=>{
    if(historyTask)return historyTask;
    history.running=true;
    historyTask=(async()=>{
      const warnings:string[]=[];store.warnings=[];
      try {await store.importLegacy(config.legacy);}catch {warnings.push("Legacy history import failed; will retry");}
      warnings.push(...store.warnings);
      try {await store.sync();history.lastSuccess=new Date().toISOString();}catch {warnings.push("History indexing failed; will retry");}
      warnings.push(...store.warnings);history.warnings=[...new Set(warnings)];
      history.lastError=history.warnings.join("\n")||null;
    })().catch(error=>{history.lastError=error instanceof Error?error.message:"History indexing failed";console.warn("[history]",history.lastError);}).finally(()=>{history.running=false;historyTask=null;});
    return historyTask;
  };
  await syncHistory();
  const collectors=new Collectors(config,store);
  const server=Bun.serve({hostname:config.host,port:config.port,fetch:createHandler(store,collectors,assets,()=>({...history}))});
  const timer=setInterval(()=>{void syncHistory();},60000);
  if(startCollectors)collectors.start();
  let closing:Promise<void>|null=null;
  return {server,store,collectors,syncHistory,close:()=>closing??=(async()=>{
    clearInterval(timer);await server.stop(true);await collectors.stop();await historyTask;store.close();
  })()};
}
