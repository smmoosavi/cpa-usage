import type {QuotaPoint} from "../models/quota";
import {windowsFor} from "./quota-chart";
import {$,make,instant,full,cards,options,updateChart,reportOrder} from "./shared";
import {valueChart} from "./value-chart";

type RequestCost={authIndex?:string|null;timestamp:string|null;cost:{usd:number|null;basis?:string|null}};
export type WindowValue={account:string;name:string;kind:string;start:number;end:number;effectiveEnd?:number;observations:number;consumed:number;cost:number;requests:number;assumed:number;usd:number|null;lowerUsd:number|null;upperUsd:number|null;reason:string};

// Reset grouping is shared with the quota report; all value calculations stay in the browser.
export function estimateWindows(points:QuotaPoint[],requests:RequestCost[]):WindowValue[]{
  const groups=new Map<string,QuotaPoint[]>();
  for(const point of points){
    if(point.scope!=="main"||!["weekly","5-hour","monthly"].includes(point.kind))continue;
    const key=JSON.stringify([point.authIndex,point.kind]);
    if(!groups.has(key))groups.set(key,[]);groups.get(key)!.push(point);
  }
  const result:WindowValue[]=[];
  for(const group of groups.values()){
    const account=group[0].authIndex;
    const usage=requests.filter(row=>row.authIndex===account&&row.timestamp).map(row=>({...row,time:Date.parse(row.timestamp!)})).sort((a,b)=>a.time-b.time);
    const windows=windowsFor(group);
    for(const [index,window] of windows.entries()){
      const nextStart=windows[index+1]?.start??Infinity;
      const samples=window.points as QuotaPoint[],latest=samples.at(-1)!;
      const value:WindowValue={account,name:latest.accountName,kind:latest.kind,start:window.start,end:window.end,observations:samples.length,consumed:0,cost:0,requests:0,assumed:0,usd:null,lowerUsd:null,upperUsd:null,reason:""};
      value.effectiveEnd=Math.min(window.end,nextStart);
      // A decrease, missing percentage, or conflicting simultaneous samples breaks a segment.
      // Keep plateaus inside each segment so rounded percentages do not lose request costs.
      let segment:QuotaPoint[]=[];let unpriced=false,minConsumed=0,maxConsumed=0;
      const flush=()=>{
        const first=segment[0],last=segment.at(-1);
        if(!first||!last||segment.length<2)return;
        const delta=last.usedPercent!-first.usedPercent!;
        if(delta<=0)return;
        const from=Date.parse(first.observedAt),to=Date.parse(last.observedAt);
        const matched=usage.filter(row=>row.time>from&&row.time<=to);
        if(!matched.length)return;
        if(matched.some(row=>row.cost.usd===null)){unpriced=true;return;}
        // Assume nearest-1-pp rounding (±0.5 pp), clipped to valid percentages.
        // Only segment endpoints contribute uncertainty; intermediate samples cancel.
        minConsumed+=Math.max(0,Math.max(0,last.usedPercent!-0.5)-Math.min(100,first.usedPercent!+0.5));
        maxConsumed+=Math.min(100,last.usedPercent!+0.5)-Math.max(0,first.usedPercent!-0.5);
        value.consumed+=delta;value.cost+=matched.reduce((sum,row)=>sum+row.cost.usd!,0);value.requests+=matched.length;
        value.assumed+=matched.filter(row=>row.cost.basis==="earliest").length;
      };
      for(const point of samples){
        const time=Date.parse(point.observedAt);
        if(time<window.start||time>window.end||time>=nextStart||point.usedPercent===null){flush();segment=[];continue;}
        const previous=segment.at(-1);
        if(previous&&point.observedAt===previous.observedAt){
          if(point.usedPercent!==previous.usedPercent){segment.pop();flush();segment=[];}
          continue;
        }
        if(previous&&point.usedPercent!<previous.usedPercent!){flush();segment=[];}
        segment.push(point);
      }
      flush();
      if(unpriced)value.reason="Matching requests include unpriced usage";
      else if(value.consumed>0&&value.requests>0){
        value.usd=value.cost*100/value.consumed;
        value.lowerUsd=value.cost*100/maxConsumed;
        value.upperUsd=value.cost===0?0:minConsumed>0?value.cost*100/minConsumed:null;
      }
      else value.reason=samples.length<2?"Only one observation":"No measurable consumption with matching priced usage";
      result.push(value);
    }
  }
  return result.sort((a,b)=>b.start-a.start||a.name.localeCompare(b.name));
}

export function renderValue(points:QuotaPoint[],requests:RequestCost[],choices:any){
  options("v-account",choices.accounts.map((account:any)=>({value:account.authIndex,label:account.name})),"All accounts");
  const from=$("v-from").value?Date.parse($("v-from").value+"T00:00:00Z"):-Infinity;
  const to=$("v-through").value?Date.parse($("v-through").value+"T00:00:00Z")+86400000:Infinity;
  const rows=estimateWindows(points,requests).filter(row=>(!$("v-kind").value||row.kind===$("v-kind").value)&&(row.effectiveEnd??row.end)>from&&row.start<to);
  const money=(value:number)=>new Intl.NumberFormat(undefined,{style:"currency",currency:"USD",maximumFractionDigits:2}).format(value);
  cards("value-cards",[["Accounts",full(new Set(rows.map(row=>row.account)).size)],["Estimated windows",full(rows.filter(row=>row.usd!==null).length)],["Unestimated windows",full(rows.filter(row=>row.usd===null).length)]]);
  const groups=new Map<string,WindowValue[]>();
  for(const row of rows){const key=JSON.stringify([row.account,row.kind]);if(!groups.has(key))groups.set(key,[]);groups.get(key)!.push(row);}
  const ordered=[...groups.values()].sort((a,b)=>reportOrder(a[0],b[0]));
  updateChart("value-charts",JSON.stringify(rows),()=>ordered.length?ordered.map(valueChart):[make("p","No weekly, 5-hour, or monthly windows match this selection.","notice")]);
  $("value-windows").replaceChildren(...rows.map(row=>{
    const tr=make("tr");
    for(const text of [row.name,row.kind,instant(row.start),instant(row.end),row.usd===null?"Unestimated":money(row.usd),money(row.cost),row.consumed.toFixed(2)+" pp",full(row.requests),full(row.observations),row.reason||(row.assumed?`${row.assumed} requests use earliest saved prices`:"Estimated from observed usage")])tr.append(make("td",text));
    return tr;
  }));
  if(!rows.length){const tr=make("tr"),td=make("td","No weekly, 5-hour, or monthly windows match this selection.","no-results");td.colSpan=10;tr.append(td);$("value-windows").append(tr);}
}
