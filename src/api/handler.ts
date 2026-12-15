import { logger } from "../logger";
import type { Collectors } from "../collectors/jobs";
import { Store } from "../storage/store";
export type Assets=Record<string,{body:string;contentType:string}>;
export function createHandler(store:Store,collectors:Collectors,assets:Assets={},historyStatus:()=>unknown=()=>null) {
  const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
  const handle=(request:Request):Response=>{
    const url=new URL(request.url),path=url.pathname,params=url.searchParams;
    if(request.method!=="GET"&&request.method!=="HEAD")return new Response("Method not allowed",{status:405,headers:{Allow:"GET, HEAD"}});
    try {
      const bounds={from:params.get("from")||undefined,to:params.get("to")||undefined};
      for(const value of Object.values(bounds))if(value&&!Number.isFinite(Date.parse(value)))return json({error:"Invalid timestamp bound"},400);
      if(bounds.from&&bounds.to&&Date.parse(bounds.from)>=Date.parse(bounds.to))return json({error:"from must be earlier than to"},400);
      if(path==="/api/status")return json({startedAt,now:new Date().toISOString(),...collectors.status(),history:historyStatus(),pricing:store.pricing?.status()??{available:false}});
      const timeZone=(path==="/api/usage/sessions"||path==="/api/usage/summary")&&params.get("timeZone")||"UTC";
      if(timeZone!=="UTC"){
        try{Temporal.Now.zonedDateTimeISO(timeZone);}
        catch{return json({error:"Invalid time zone"},400);}
      }
      if(path==="/api/usage/sessions") {
        const day=params.get("date")??undefined;
        if(day!==undefined&&(!/^\d{4}-\d{2}-\d{2}$/.test(day)||!Number.isFinite(Date.parse(day))||new Date(day).toISOString().slice(0,10)!==day))return json({error:"Invalid date"},400);
        return json(store.sessions(day,timeZone));
      }
      if(path==="/api/usage/summary"||path==="/api/usage/requests") {
        const filter={...bounds,account:params.get("account")||undefined,model:params.get("model")||undefined,provider:params.get("provider")||undefined,status:params.get("status")||undefined,search:params.get("search")||undefined};
        if(filter.status&&!['ok','failed'].includes(filter.status))return json({error:"Invalid status"},400);
        if(path.endsWith("summary"))return json({...store.summary(filter,timeZone),choices:store.usageChoices(),pricing:store.pricing?.status()??{available:false}});
        const limit=Number(params.get("limit")??50),offset=Number(params.get("offset")??0);
        if(!Number.isSafeInteger(limit)||limit<1||limit>200||!Number.isSafeInteger(offset)||offset<0)return json({error:"Invalid pagination"},400);
        return json(store.requests(filter,limit,offset));
      }
      if(path==="/api/quota/history")return json({points:store.quotaHistory({...bounds,account:params.get("account")||undefined,scope:params.get("scope")||undefined,kind:params.get("kind")||undefined})});
      if(path==="/api/quota/accounts") {
        const points=store.quotaHistory();const accounts=new Map();const scopes=new Map();
        for(const point of points){accounts.set(point.authIndex,{authIndex:point.authIndex,name:point.accountName,planType:point.planType,lastObservedAt:point.observedAt});scopes.set(point.scope,point.scopeLabel);}
        return json({accounts:[...accounts.values()],scopes:[...scopes].map(([id,label])=>({id,label})),kinds:[...new Set(points.map(point=>point.kind))]});
      }
      const asset=Object.hasOwn(assets,path)?assets[path]:null;
      if(asset)return new Response(request.method==="HEAD"?null:asset.body,{headers:{"Content-Type":asset.contentType,"Cache-Control":"no-cache","X-Content-Type-Options":"nosniff"}});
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
