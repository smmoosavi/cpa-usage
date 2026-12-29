import {hourlyChart,hourlyCosts} from "./hourly-cost";
import {isWeek} from "./weekly-pan";
import type {QuotaPoint} from "../models/quota";
import {estimateWindows,type RequestCost,type WindowValue} from "./value";
import {absolute,calendarISO,wall,zone} from "./calendar";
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

type Scale=ReturnType<typeof numberAxis> & {opacity?:Map<number,number>};
const activeCharts=new WeakMap<HTMLElement,()=>void>();

export function renderWeekly(points:QuotaPoint[],requests:RequestCost[],from:number,to:number){
  const main=points.filter(p=>p.scope==="main"&&(p.kind==="weekly"||p.kind==="5-hour"));
  const accounts=new Map(main.filter(p=>p.kind==="weekly").map(p=>[p.authIndex,p.accountName]));
  options("w-account",[...accounts].map(([value,label])=>({value,label})),"All accounts");
  const account=$("w-account").value;
  const rows=estimateWindows(main.filter(p=>!account||p.authIndex===account),requests);
  // Reuse estimated windows and request steps across animation frames.
  const costs=hourlyCosts(requests);
  const hourlyScales=new Map<string,Scale>();
  const cache=new Map<WindowValue,Series>();
  const root=$("weekly-charts");
  activeCharts.get(root)?.();
  let idle:number|undefined,animation:number|undefined;
  function cancel(){
    if(idle!==undefined)window.clearTimeout(idle);
    if(animation!==undefined)cancelAnimationFrame(animation);
  }
  activeCharts.set(root,cancel);
  const scales=new Map<string,Scale>();
  function draw(from:number,to:number,panning=false){
    cancel();
    const selected=rows.filter(r=>r.kind==="weekly"&&endOf(r)>Math.max(from,r.start)&&r.start<to);
    const groups=new Map<string,Series[]>();
    for(const week of selected){
      if(!groups.has(week.account))groups.set(week.account,[]);
      if(!cache.has(week))cache.set(week,{week,...weekUsage(week,rows,requests)});
      groups.get(week.account)!.push(cache.get(week)!);
    }
    const charts=[...groups.values()].sort((a,b)=>a[0].week.name.localeCompare(b[0].week.name));
    root.dataset.pannable=String(isWeek(to-from));
    const range=from+"/"+to;
    const previous=new Map<string,number>();
    for(const panel of root.children){
      const plot=panel.children[1];
      if(plot&&(panning||plot.dataset.range===range) && plot.scrollWidth>plot.clientWidth)previous.set(plot.dataset.account,plot.scrollLeft);
    }
    const axis=charts.length?reportAxis(selected,[],from,to):undefined;
    const views=charts.map(series=>{
      const account=series[0].week.account;
      const boxes=series.flatMap(s=>s.boxes).filter(b=>b.stop>from&&b.start<to);
      const maximum=Math.max(...series.map(s=>Math.max(s.week.usd??0,s.total)),...boxes.map(b=>b.base+Math.max(b.used,b.capacity??0)));
      const target=numberAxis(maximum);
      const initial=panning?scales.get(account)??target:target;
      const hours=costs(account,axis!.start,axis!.end);
      const hourlyTarget=numberAxis(hours.reduce((max,b)=>Math.max(max,b.total),0));
      const hourlyInitial=panning?hourlyScales.get(account)??hourlyTarget:hourlyTarget;
      return {series,account,boxes,target,initial,hours,hourlyTarget,hourlyInitial};
    });
    const changed=(a:Scale,b:Scale)=>a.opacity||a.max!==b.max||a.ticks.length!==b.ticks.length;
    const resize=views.some(v=>changed(v.initial,v.target)||changed(v.hourlyInitial,v.hourlyTarget));
    function paint(progress:number){
      const plots:HTMLElement[]=[];
      updateChart("weekly-charts",panning?range+"/"+progress:JSON.stringify([from,to,charts,views.map(v=>v.hours)]),()=>{
        if(!axis)return [make("p","No weekly quota windows overlap the selected dates.","notice")];
        return views.map(({series,account,boxes,initial,target,hours,hourlyInitial,hourlyTarget})=>{
          const scale=interpolateScale(initial,target,progress);
          scales.set(account,scale);
          const panel=weeklyChart(series,axis,boxes,scale);
          const hourlyScale=interpolateScale(hourlyInitial,hourlyTarget,progress);
          hourlyScales.set(account,hourlyScale);
          const hourly=hourlyChart(axis,hours,hourlyScale);
          panel.children[1].append(hourly);
          plots.push(panel.children[1]);
          return panel;
        });
      });
      for(const plot of plots){
        plot.dataset.range=range;
        const endpoint=Number(plot.dataset.endpoint??1)*plot.scrollWidth;
        plot.scrollLeft=previous.get(plot.dataset.account!)??Math.max(0,endpoint-plot.clientWidth+40);
      }
    }
    // A refresh may reuse an unchanged chart without calling the builder.
    for(const view of views){
      scales.set(view.account,view.initial);
      hourlyScales.set(view.account,view.hourlyInitial);
    }
    paint(0);
    if(!resize)return;
    function settle(){
      if(root.dataset.dragging){
        idle=window.setTimeout(settle,80);
        return;
      }
      if(matchMedia("(prefers-reduced-motion: reduce)").matches){paint(1);return;}
      const start=performance.now();
      function tick(now:number){
        const t=Math.min(1,Math.max(0,(now-start)/250));
        paint(1-(1-t)**3);
        if(t<1)animation=requestAnimationFrame(tick);
      }
      animation=requestAnimationFrame(tick);
    }
    idle=window.setTimeout(settle,140);
  }
  draw(from,to);
  return draw;
}

type Series={week:WindowValue}&ReturnType<typeof weekUsage>;

export function interpolateScale(initial:Scale,target:Scale,progress:number):Scale{
  if(progress===0)return initial;
  if(progress===1)return target;
  const max=initial.max+(target.max-initial.max)*progress;
  // Crossfade tick sets while keeping every label at its true dollar position.
  const ticks=[...new Set([...initial.ticks,...target.ticks])].filter(n=>n<=max).sort((a,b)=>a-b);
  const opacity=new Map<number,number>();
  for(const n of ticks){
    const from=initial.opacity?.get(n)??Number(initial.ticks.includes(n));
    const to=Number(target.ticks.includes(n));
    opacity.set(n,(from+(to-from)*progress)*Math.min(1,Math.max(0,(max-n)/max*20+progress)));
  }
  return {max,ticks,opacity};
}

function weeklyChart(series:Series[],axis:ReturnType<typeof reportAxis>,boxes:Series["boxes"],scale:Scale){
  const {name,account}=series[0].week;
  const panel=make("section",undefined,"panel quota-panel"),head=make("div",undefined,"section-head");
  head.append(make("h2",name,"window-title"),
    make("span",series.length+" weekly window"+(series.length===1?"":"s")+" · USD · "+zone(),"section-note"));
  const wrap=make("div",undefined,"quota-chart");
  wrap.dataset.account=account;
  const svg=svgNode("svg",{viewBox:"0 0 1000 300",role:"img","aria-label":name+" weekly usage and five-hour allowances in USD"});
  const {left,right,x,start,end}=axis;
  if(isWeek(end-start)){
    // Anchor labels to local midnight, including across daylight saving changes.
    const day=86400000;
    for(let d=Math.floor(wall(start)/day)*day;d<=wall(end)+day;d+=day){
      const time=absolute(d),pos=x(time);
      const opacity=Math.min(1,1+(pos-left)/20,1+(right-pos)/20);
      if(opacity>0)svg.append(svgNode("text",{x:pos,y:279,"text-anchor":"middle",fill:"var(--muted)",opacity},calendarISO(time).slice(5,10)));
    }
  }else drawTimeAxis(svg,axis);
  const {max,ticks}=scale;
  const axisMoney=new Intl.NumberFormat(undefined,{style:"currency",currency:"USD",minimumFractionDigits:0,maximumSignificantDigits:14});
  const y=(n:number)=>250-225*n/max;
  const green="var(--chart-1)",ink="var(--chart-2)";
  for(const n of ticks){
    const opacity=scale.opacity?.get(n)??1;
    svg.append(svgNode("text",{opacity,x:left-10,y:y(n)+4,"text-anchor":"end",fill:"var(--muted)","font-size":11},axisMoney.format(n)),
      svgNode("line",{opacity,x1:left,x2:right,y1:y(n),y2:y(n),stroke:"var(--border)","stroke-dasharray":"4 5"}));
  }
  const resets=new Map<number,number>();
  for(const {week,total} of series){
    const first=Math.max(start,week.start),last=Math.min(end,endOf(week));
    const a=x(first),b=x(last);
    const allowance=week.usd;
    if(allowance!==null){
      // Early resets shorten the line without changing the scheduled weekly pace.
      const pace=(time:number)=>y(allowance*(time-week.start)/(week.end-week.start));
      svg.append(svgNode("line",{x1:a,x2:b,y1:pace(first),y2:pace(last),stroke:"var(--destructive)",
        "stroke-opacity":.8,"stroke-width":1.4,"stroke-dasharray":"6 4","pointer-events":"none"}));
    }
    const label=instant(week.start)+" – "+instant(endOf(week))+" · "+money(total)+" used this week · "+
      (week.usd===null?"Weekly estimate unavailable":money(week.usd)+" estimated weekly allowance");
    const top=y(allowance??max),stroke=allowance===null?"var(--muted)":ink;
    const frame=svgNode("g",{tabindex:0,"aria-label":label});
    frame.append(svgNode("rect",{x:a,y:top,width:b-a,height:250-top,fill:stroke,"fill-opacity":.055}));
    frame.append(svgNode("line",{x1:a,x2:b,y1:top,y2:top,stroke,"stroke-opacity":.85,
      "stroke-width":1.6,"stroke-dasharray":allowance===null?"4 5":"none"}));
    for(const [pos,open,arrow] of [[a,week.start<start,"←"],[b,endOf(week)>end,"→"]] as const){
      if(open)frame.append(svgNode("text",{x:pos,y:top-6,"text-anchor":"middle",fill:stroke,"font-size":18},arrow));
      else resets.set(pos,Math.min(top,resets.get(pos)??top));
    }
    if(week.start>=start)frame.append(svgNode("line",{x1:a,x2:a,y1:250,y2:257,stroke:ink,"stroke-width":2}));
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
    g.append(rect(b.used,{fill:green,"fill-opacity":.28}));
    if(b.capacity!==null){
      const cap=y(b.base+b.capacity);
      g.append(rect(b.capacity,{class:"five-hour-capacity",fill:"var(--muted)","fill-opacity":.1}),
        svgNode("line",{x1:a,x2:a+width,y1:cap,y2:cap,stroke:"var(--muted)","stroke-opacity":.8}));
    }
    svg.append(g);
  }
  // Draw each boundary once, even when two windows share a reset.
  for(const [pos,top] of resets){
    const boundary={x1:pos,x2:pos,y1:top,y2:250,"pointer-events":"none"};
    svg.append(svgNode("line",{...boundary,stroke:"var(--card)","stroke-width":4}),
      svgNode("line",{...boundary,stroke:ink,"stroke-width":1.25,"stroke-opacity":.66}));
  }
  const now=Date.now();
  let latest:{time:number,total:number}|undefined;
  for(const {week,line} of series){
    const first=Math.max(start,week.start),until=Math.min(now,end,endOf(week));
    if(until<=first)continue;
    // Preserve usage before the viewport without connecting separate reset windows.
    const base=line.findLast(p=>p.time<first)?.total??0;
    const steps=line.filter(p=>p.time>=first&&p.time<until).map(p=>"H"+x(p.time)+"V"+y(p.total)).join("");
    if(!latest||until>latest.time)latest={time:until,total:line.findLast(p=>p.time<until)?.total??0};
    const d="M"+x(first)+" "+y(base)+steps+"H"+x(until);
    svg.append(svgNode("path",{d,stroke:green,"stroke-width":2.5,"stroke-linejoin":"round",fill:"none","pointer-events":"none"}));
  }
  if(latest){
    // Match the inclusive final minute on the Through date axis.
    const through=instant(axis.through&&latest.time===end ? end-1 : latest.time).slice(0,16)+" "+zone();
    const summary="Latest visible week · "+money(latest.total)+" used through "+through;
    const dot=svgNode("circle",{cx:x(latest.time),cy:y(latest.total),r:4.5,fill:green,stroke:"var(--card)","stroke-width":2});
    dot.append(svgNode("title",{},summary));
    svg.append(dot);
    wrap.dataset.endpoint=String(x(latest.time)/1000);
    const readout=make("div",undefined,"weekly-total");
    readout.append(make("strong",money(latest.total)+" used"),make("span","Latest visible week · through "+through,"section-note"));
    head.append(readout);
  }
  wrap.append(svg);
  const notes=["Arrows mark weeks that extend beyond the selected dates. Hover for usage and allowance details."];
  if(series.some(s=>s.week.usd===null))notes.push("Weeks with dashed tops have no allowance estimate.");
  if(!boxes.length)notes.push("No five-hour windows observed.");
  else if(boxes.some(b=>b.capacity===null))notes.push("Five-hour windows without estimates have no top line.");
  const missing=series.reduce((sum,s)=>sum+s.missing,0);
  if(missing)notes.push("Unpriced requests excluded across these weeks: "+missing+".");
  const key=make("div",undefined,"chart-legend weekly-key");
  for(const [style,label] of [["total","Cumulative usage"],["used","5h usage"],["capacity","5h allowance"],["limit","Weekly allowance"],["pace","Even pace"]]){
    key.append(make("span",label,"legend-item "+style));
  }
  panel.append(head,wrap,key,make("p",notes.join(" "),"muted value-chart-note"));
  return panel;
}
