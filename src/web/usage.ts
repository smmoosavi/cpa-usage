import {hourZone,instant,nextHour,zone} from "./calendar";
import {numberAxis} from "./chart-axes";
import {$,make,full,compact,seconds,percent,cards,options,updateChart} from "./shared";
export const dollars=(value:number|null|undefined)=>value==null?"Cost unavailable":new Intl.NumberFormat("en-US",{style:"currency",currency:"USD",minimumFractionDigits:2,maximumFractionDigits:6}).format(value);
const costLabel=(value:number|null|undefined,available:boolean)=>value==null?(available?"Unpriced":"Cost unavailable"):dollars(value);
export const series=[
  {key:"uncached",label:"Input (uncached)",color:"var(--chart-1)"},
  {key:"cached",label:"Cache read",color:"var(--chart-2)"},
  {key:"cacheWrite",label:"Cache write",color:"var(--chart-3)"},
  {key:"output",label:"Output",color:"var(--chart-4)"},
  {key:"unclassified",label:"Other tokens",color:"var(--chart-5)"},
];
export function timeBuckets(values:Record<string,any>,hourly:boolean){
  const buckets=new Map(Object.entries(values)),known=[...buckets.keys()].filter(key=>key!=="Unknown").sort();
  if(known.length){
    const end=Date.parse(known.at(-1)!);
    for(let cursor=Date.parse(known[0]);cursor<=end;cursor=hourly?nextHour(cursor):cursor+86400000){
      const iso=new Date(cursor).toISOString(),key=hourly?iso.slice(0,19)+"Z":iso.slice(0,10);
      if(!buckets.has(key))buckets.set(key,{total:0});
    }
  }
  return [...buckets].sort(([a],[b])=>a==="Unknown"?1:b==="Unknown"?-1:a.localeCompare(b));
}
function activity(id:string,legend:string,values:Record<string,any>,hourly:boolean,available:boolean){
  const entries=timeBuckets(values,hourly),sum=(totals:any)=>series.reduce((sum,part)=>sum+(totals[part.key]??0),0),max=numberAxis(entries.reduce((max,[,totals])=>Math.max(max,totals.total,sum(totals)),1)).max;
  $(legend).replaceChildren(...series.filter(part=>part.key!=="unclassified"||entries.some(([,totals])=>totals.unclassified)).map(part=>{const item=make("span",undefined,"legend-item"),swatch=make("span",undefined,"swatch");swatch.style.background=part.color;item.append(swatch,make("span",part.label));return item;}));
  updateChart(id,JSON.stringify([available,entries]),()=>{
  if(!entries.length)return [make("p","No requests match your filters.","no-results")];
  const bars=make("div",undefined,"activity-bars");
  for(const [key,totals]of entries){const column=make("div",undefined,"day"),track=make("div",undefined,"day-track"),bar=make("div",undefined,"day-bar"),stack=sum(totals);
    const hour=hourly&&key!=="Unknown"?Date.parse(key):null;
    const displayed=hour===null?key:instant(hour);
    const details=["Estimated API token cost: "+costLabel(totals.costUsd,available),displayed+(key==="Unknown"?"":" "+(hour===null?zone():hourZone(hour))),"Total: "+full(totals.total),...series.map(part=>part.label+": "+full(totals[part.key]??0))].join("\n");
    column.title=details;column.tabIndex=0;column.setAttribute("role","img");column.setAttribute("aria-label",details);column.dataset.focusKey=key;column.dataset.bucket=key;column.dataset.total=totals.total;bar.style.height=stack/max*100+"%";
    for(const part of series){const value=totals[part.key]??0;if(!value)continue;const segment=make("div",undefined,"stack-segment");segment.style.height=value/stack*100+"%";segment.style.background=part.color;segment.dataset.tokens=value;segment.dataset.series=part.key;bar.append(segment);}
    const label=key==="Unknown"?key:hourly?displayed.slice(5,10)+"\n"+displayed.slice(11,16):key;
    track.append(bar);column.append(make("span",compact(totals.total),"day-value"),track,make("span",label,"day-label"));bars.append(column);
  }return [bars];});
}
function costActivity(values:Record<string,any>,available:boolean){
  const entries=timeBuckets(values,false),max=numberAxis(entries.reduce((max,[,totals])=>Math.max(max,totals.costUsd??0),0)).max;
  updateChart("daily-cost",JSON.stringify([available,entries]),()=>{
    if(!available)return [make("p","Cost unavailable. Waiting for pricing data.","no-results")];
    if(!entries.length)return [make("p","No requests match your filters.","no-results")];
    const bars=make("div",undefined,"activity-bars");
    for(const [key,totals] of entries){
      const value=totals.requests===undefined?0:totals.costUsd;
      const column=make("div",undefined,"day"),track=make("div",undefined,"day-track"),bar=make("div",undefined,"day-bar");
      const details=`${key} ${zone()}\nEstimated API token cost: ${value==null?"Unpriced":dollars(value)}${totals.unpricedRequests?`\n${full(totals.unpricedRequests)} unpriced requests; total is partial`:""}`;
      column.title=details;column.tabIndex=0;column.dataset.focusKey=key;column.setAttribute("role","img");column.setAttribute("aria-label",details);
      bar.style.height=(value??0)/max*100+"%";bar.style.background="var(--chart-1)";
      track.append(bar);column.append(make("span",value==null?"Unpriced":dollars(value)+(totals.unpricedRequests?"*":""),"day-value"),track,make("span",key,"day-label"));bars.append(column);
    }
    return [bars];
  });
}
export function renderUsage(summary:any,requests:any,offset:number){
  options("model",summary.choices.models.map((value:string)=>({value,label:value})),"All models");options("provider",summary.choices.providers.map((value:string)=>({value,label:value})),"All providers");
  const pricing=summary.pricing,available=pricing?.available===true;
  const t=summary.totals;cards("usage-cards",[["Total requests",full(t.requests),`${full(t.failures)} failed · ${percent(t.requests?t.failures/t.requests:0)} failure rate`],["Total tokens",compact(t.total),full(t.total)+" tokens processed"],["Cache read rate",percent(t.input?t.cached/t.input:0),`${compact(t.cached)} of ${compact(t.input)} input tokens`],["Average latency",seconds(t.averageLatencyMs),"Measured request duration"],["Estimated API token cost"+(t.pricedRequests&&t.unpricedRequests?" (partial)":""),costLabel(t.costUsd,available),`${full(t.pricedRequests??0)} priced · ${full(t.unpricedRequests??t.requests)} unpriced requests`]]);
  $("pricing-note").textContent=pricing?.available?`API token estimate in USD · LiteLLM prices observed ${pricing.observedAt?instant(pricing.observedAt).slice(0,10):"unknown"}${pricing.stale?" · Saved prices may be outdated":""}. ${t.assumedPriceRequests?full(t.assumedPriceRequests)+" requests use earliest saved prices because they predate pricing history or have no timestamp. ":""}Excludes tool fees and subscription charges.`:pricing?.enabled===false?"Cost unavailable. No saved prices; automatic pricing downloads are disabled.":"Cost unavailable. Pricing downloads automatically; usage reporting remains available.";
  const dates=Object.keys(summary.byDay).filter(day=>day!=="Unknown").sort();$("usage-range").textContent=dates.length?`${dates[0]} → ${dates.at(-1)} · ${zone()}`:"No dated requests";
  activity("daily","daily-legend",summary.byDay,false,available);activity("hourly","hourly-legend",summary.byHour,true,available);
  costActivity(summary.byDay,pricing?.available===true);
  $("models").replaceChildren();const models=Object.entries(summary.byModel).sort((a:any,b:any)=>b[1].total-a[1].total),max=numberAxis(models.reduce((max,[,t]:any)=>Math.max(max,t.total),1)).max;
  for(const [name,totals]of models as any){const row=make("div",undefined,"model-row"),label=make("div",undefined,"model-label"),track=make("div",undefined,"track"),bar=make("div",undefined,"bar");label.append(make("span",name),make("strong",full(totals.total)+" tokens · "+(costLabel(totals.costUsd,available))+(totals.unpricedRequests&&totals.costUsd!=null?" (partial)":"")));bar.style.width=totals.total/max*100+"%";track.append(bar);row.append(label,track);$("models").append(row);}
  if(!models.length)$("models").append(make("p","No model usage to show.","no-results"));
  $("request-count").textContent=" / "+full(requests.total);$("requests").replaceChildren();
  for(const row of requests.rows){const tr=make("tr"),model=make("td"),status=make("td");model.append(make("span",row.model,"model-cell"),make("span",row.provider,"provider-cell"));status.append(make("span",row.failed?"Failed":"Success",row.failed?"status failed":"status"));if(row.failed&&row.statusCode)status.append(make("span",["HTTP "+row.statusCode,row.errorCode].filter(Boolean).join(" · "),"provider-cell"));tr.append(make("td",row.timestamp?instant(row.timestamp):"Unknown"),model,status);for(const value of [...["input","output","cached","cacheWrite","reasoning","total"].map(key=>full(row[key])),seconds(row.latency),seconds(row.ttft)])tr.append(make("td",value));const cost=make("td",row.cost?.usd!=null?dollars(row.cost.usd):row.cost?.reason==="Cost unavailable"?"Cost unavailable":"Unpriced");cost.title=row.cost?.usd!=null?`API token estimate${row.cost.basis==="earliest"?" · Earliest saved prices assumed":""}`:row.cost?.reason??"Cost unavailable";tr.append(cost);$("requests").append(tr);}
  if(!requests.rows.length){const tr=make("tr"),td=make("td","No requests match your filters.","no-results");td.colSpan=12;tr.append(td);$("requests").append(tr);}
  $("page").textContent=requests.total?`${full(offset+1)}–${full(offset+requests.rows.length)} of ${full(requests.total)} requests`:"0 requests";$("previous").disabled=offset===0;$("next").disabled=offset+requests.rows.length>=requests.total;
}
