import type {QuotaPoint} from "../models/quota";
import {estimateWindows,type RequestCost,type WindowValue} from "./value";
import {zone} from "./calendar";
import {reportAxis,drawTimeAxis,numberAxis} from "./chart-axes";
import {$,make,options,instant,svgNode,updateChart} from "./shared";

const money=(n:number)=>"$"+n.toFixed(2);
const endOf=(row:WindowValue)=>row.effectiveEnd??row.end;

export function weekUsage(week:WindowValue,rows:WindowValue[],requests:RequestCost[]){
  const end=endOf(week);
  const events=requests.filter(r=>r.authIndex===week.account&&r.timestamp)
    .map(r=>({time:Date.parse(r.timestamp!),usd:r.cost.usd}))
    .filter(r=>r.time>=week.start&&r.time<end).sort((a,b)=>a.time-b.time);
  let total=0,missing=0;
  const line=events.map(({time,usd})=>{
    if(usd===null)missing++;
    total+=usd??0;
    return {time,total};
  });
  const before=(time:number)=>line.findLast(p=>p.time<time)?.total??0;
  const boxes=rows.filter(r=>r.account===week.account&&r.kind==="5-hour"&&r.start<end&&endOf(r)>week.start)
    .map(r=>{
      const start=Math.max(week.start,r.start),stop=Math.min(end,endOf(r)),base=before(start);
      return {start,stop,base,used:before(stop)-base,capacity:r.usd};
    });
  return {line,boxes,total,missing};
}

export function renderWeekly(points:QuotaPoint[],requests:RequestCost[],from:number,to:number){
  const main=points.filter(p=>p.scope==="main"&&(p.kind==="weekly"||p.kind==="5-hour"));
  const accounts=new Map(main.filter(p=>p.kind==="weekly").map(p=>[p.authIndex,p.accountName]));
  options("w-account",[...accounts].map(([value,label])=>({value,label})),"All accounts");
  const account=$("w-account").value;
  const rows=estimateWindows(main.filter(p=>!account||p.authIndex===account),requests);
  const selected=rows.filter(r=>r.kind==="weekly"&&endOf(r)>Math.max(from,r.start)&&r.start<to);
  const groups=new Map<string,Series[]>();
  for(const week of selected){
    if(!groups.has(week.account))groups.set(week.account,[]);
    groups.get(week.account)!.push({week,...weekUsage(week,rows,requests)});
  }
  const charts=[...groups.values()].sort((a,b)=>a[0].week.name.localeCompare(b[0].week.name));
  updateChart("weekly-charts",JSON.stringify([from,to,charts]),()=>{
    if(!charts.length)return [make("p","No weekly quota windows overlap the selected dates.","notice")];
    const axis=reportAxis(selected,[],from,to);
    return charts.map(series=>weeklyChart(series,axis));
  });
}

type Series={week:WindowValue}&ReturnType<typeof weekUsage>;

function weeklyChart(series:Series[],axis:ReturnType<typeof reportAxis>){
  const {name,account}=series[0].week;
  const panel=make("section",undefined,"panel quota-panel"),head=make("div",undefined,"section-head");
  head.append(make("h2",name,"window-title"),
    make("span",series.length+" weekly window"+(series.length===1?"":"s")+" · USD · "+zone(),"section-note"));
  const wrap=make("div",undefined,"quota-chart");
  const svg=svgNode("svg",{viewBox:"0 0 1000 300",role:"img","aria-label":name+" weekly usage and five-hour allowances in USD"});
  const {left,right,x,start,end}=axis;
  drawTimeAxis(svg,axis);
  const boxes=series.flatMap(s=>s.boxes).filter(b=>b.stop>start&&b.start<end);
  const maximum=Math.max(...series.map(s=>Math.max(s.week.usd??0,s.total)),...boxes.map(b=>b.base+Math.max(b.used,b.capacity??0)));
  const {max,ticks}=numberAxis(maximum);
  const axisMoney=new Intl.NumberFormat(undefined,{style:"currency",currency:"USD",minimumFractionDigits:0,maximumSignificantDigits:14});
  const y=(n:number)=>250-225*n/max;
  const green="var(--chart-1)",ink="var(--foreground)";
  for(const n of ticks){
    svg.append(svgNode("text",{x:left-10,y:y(n)+4,"text-anchor":"end",fill:"var(--muted)","font-size":11},axisMoney.format(n)),
      svgNode("line",{x1:left,x2:right,y1:y(n),y2:y(n),stroke:"var(--border)","stroke-dasharray":"4 5"}));
  }
  for(const {week,total} of series){
    const a=x(Math.max(start,week.start)),b=x(Math.min(end,endOf(week)));
    const label=instant(week.start)+" – "+instant(endOf(week))+" · "+money(total)+" used this week · "+
      (week.usd===null?"Weekly estimate unavailable":money(week.usd)+" estimated weekly allowance");
    const frame=svgNode("rect",{x:a,y:y(week.usd??max),width:b-a,height:250-y(week.usd??max),
      stroke:week.usd===null?"var(--muted)":ink,"stroke-dasharray":week.usd===null?"4 5":"none",fill:"transparent",tabindex:0,"aria-label":label});
    frame.dataset.focusKey=JSON.stringify([account,"week",week.start]);
    frame.append(svgNode("title",{},label));
    svg.append(frame);
  }
  for(const b of boxes){
    const label=instant(b.start)+" – "+instant(b.stop)+" · "+money(b.used)+" used · "+(b.capacity===null?"No estimate":money(b.capacity)+" estimated allowance");
    const g=svgNode("g",{tabindex:0,role:"img","aria-label":label});
    g.dataset.focusKey=JSON.stringify([account,"5h",b.start]);
    g.append(svgNode("title",{},label));
    const a=x(Math.max(start,b.start)),width=x(Math.min(end,b.stop))-a;
    const rect=(amount:number,attrs:object)=>svgNode("rect",{x:a,width,y:y(b.base+amount),height:y(b.base)-y(b.base+amount),...attrs});
    g.append(rect(b.used,{fill:green,opacity:.35}));
    if(b.capacity!==null)g.append(rect(b.capacity,{fill:"transparent",stroke:ink,"stroke-width":1,"stroke-opacity":.45}));
    svg.append(g);
  }
  for(const {week,line} of series){
    const first=Math.max(start,week.start),until=Math.min(Date.now(),end,endOf(week));
    if(until<=first)continue;
    // Preserve usage before the viewport without connecting separate reset windows.
    const base=line.findLast(p=>p.time<first)?.total??0;
    const steps=line.filter(p=>p.time>=first&&p.time<until).map(p=>"H"+x(p.time)+"V"+y(p.total)).join("");
    const d="M"+x(first)+" "+y(base)+steps+"H"+x(until);
    svg.append(svgNode("path",{d,stroke:green,"stroke-width":2,fill:"none","pointer-events":"none"}));
  }
  wrap.append(svg);
  const notes=["Hover over a week or five-hour window for its full usage and allowance."];
  if(series.some(s=>s.week.usd===null))notes.push("Dashed weeks have no allowance estimate.");
  if(!boxes.length)notes.push("No five-hour windows observed.");
  else if(boxes.some(b=>b.capacity===null))notes.push("Five-hour windows without estimates have no outline.");
  const missing=series.reduce((sum,s)=>sum+s.missing,0);
  if(missing)notes.push("Unpriced requests excluded across these weeks: "+missing+".");
  panel.append(head,wrap,make("p",notes.join(" "),"muted value-chart-note"));
  return panel;
}
