import {Reports} from "./reports";
import {quotaChoices} from "../models/quota-choices";
import { Changes } from "./changes";
import { logger } from "../logger";
import type { Collectors } from "../collectors/jobs";
import { Store } from "../storage/store";
export type Assets=Record<string,{body:string;contentType:string}>;
export function createHandler(store:Store,collectors:Collectors,assets:Assets={},historyStatus:()=>unknown=()=>null) {
  const reports=new Reports();
  const quota=new Changes(()=>store.quotaRows());
  const costs=new Changes(()=>store.valueCosts());
  const handle=(request:Request):Response=>{
    function send(body:string,type:string,status=200){
      const headers=new Headers({"Content-Type":type,"X-Content-Type-Options":"nosniff","Vary":"Accept-Encoding","Cache-Control":"no-store"});
      if(status===200&&!params.has("changes")){
        const tag='W/"'+new Bun.CryptoHasher("sha256").update(body).digest("hex")+'"';
        headers.set("Cache-Control","private, no-cache");
        headers.set("ETag",tag);
        if(request.headers.get("If-None-Match")?.split(",").some(value=>[tag,"*"].includes(value.trim())))return new Response(null,{status:304,headers});
      }
      const gzip=body.length>=512&&request.headers.get("Accept-Encoding")?.split(",").some(item=>/^gzip(?:\s*;\s*q=(?!0(?:\.0*)?$)[0-9.]+)?$/i.test(item.trim()));
      if(gzip)headers.set("Content-Encoding","gzip");
      return new Response(request.method==="HEAD"?null:gzip?Bun.gzipSync(body,{level:4}):body,{status,headers});
    }
    const json=(data:unknown,status=200)=>send(JSON.stringify(data),"application/json;charset=utf-8",status);
    const url=new URL(request.url),path=url.pathname,params=url.searchParams;
    function report(data:Record<string,unknown>){
      if(!params.has("changes"))return json(data);
      const update=reports.read(path,data,params.get("since"));
      return update?json(update):new Response(null,{status:204,headers:{"Cache-Control":"no-store"}});
    }
    if(request.method!=="GET"&&request.method!=="HEAD")return new Response("Method not allowed",{status:405,headers:{Allow:"GET, HEAD"}});
    try {
      const bounds={from:params.get("from")||undefined,to:params.get("to")||undefined};
      for(const value of Object.values(bounds))if(value&&!Number.isFinite(Date.parse(value)))return json({error:"Invalid timestamp bound"},400);
      if(bounds.from&&bounds.to&&Date.parse(bounds.from)>=Date.parse(bounds.to))return json({error:"from must be earlier than to"},400);
      if(path==="/api/status")return json({startedAt,now:new Date().toISOString(),...collectors.status(),authEvents:store.authEvents(),history:historyStatus(),pricing:store.pricing?.status()??{available:false}});
      const timeZone=(path==="/api/usage/sessions"||path==="/api/usage/summary")&&params.get("timeZone")||"UTC";
      if(timeZone!=="UTC"){
        try{Temporal.Now.zonedDateTimeISO(timeZone);}
        catch{return json({error:"Invalid time zone"},400);}
      }
      if(params.has("changes")&&(path==="/api/quota/history"||path==="/api/usage/costs")){
        const since=params.get("since"),version=store.changeVersion();
        const result=path==="/api/quota/history"?quota.read(version,since):costs.read(version+JSON.stringify(store.pricing?.snapshots.map(({observedAt,hash})=>[observedAt,hash])),since);
        return result?json(result):new Response(null,{status:204,headers:{"Cache-Control":"no-store"}});
      }
      if(path==="/api/usage/sessions") {
        const day=params.get("date")??undefined;
        if(day!==undefined&&(!/^\d{4}-\d{2}-\d{2}$/.test(day)||!Number.isFinite(Date.parse(day))||new Date(day).toISOString().slice(0,10)!==day))return json({error:"Invalid date"},400);
        return report(store.sessions(day,timeZone));
      }
      if(path==="/api/usage/summary"||path==="/api/usage/requests") {
        const filter={...bounds,account:params.get("account")||undefined,model:params.get("model")||undefined,provider:params.get("provider")||undefined,status:params.get("status")||undefined,search:params.get("search")||undefined};
        if(filter.status&&!['ok','failed'].includes(filter.status))return json({error:"Invalid status"},400);
        if(path.endsWith("summary"))return report({...store.summary(filter,timeZone),choices:store.usageChoices(),pricing:store.pricing?.status()??{available:false}});
        const limit=Number(params.get("limit")??50),offset=Number(params.get("offset")??0);
        if(!Number.isSafeInteger(limit)||limit<1||limit>200||!Number.isSafeInteger(offset)||offset<0)return json({error:"Invalid pagination"},400);
        return report(store.requests(filter,limit,offset));
      }
      if(path==="/api/quota/history")return json({points:store.quotaHistory({...bounds,account:params.get("account")||undefined,scope:params.get("scope")||undefined,kind:params.get("kind")||undefined})});
      if(path==="/api/quota/accounts")return json(quotaChoices(store.quotaHistory()));
      const asset=Object.hasOwn(assets,path)?assets[path]:null;
      if(asset)return send(asset.body,asset.contentType);
      return json({error:"Not found"},404);
    }catch(error){logger.error("[http]",error instanceof Error?error.message:"Request failed");return json({error:"Request failed"},500);}
  };
  return (request:Request):Response=>{
    const started=performance.now();
    const response=handle(request);
    logger.debug(`[http] ${request.method} ${new URL(request.url).pathname} ${response.status} ${(performance.now()-started).toFixed(1)}ms`);
    return response;
  };
}
const startedAt=new Date().toISOString();
