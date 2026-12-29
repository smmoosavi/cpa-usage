import type {CostParts} from "../pricing/catalog";
import type {RequestCost} from "./value";
import {wall,instant,zone} from "./calendar";
import type {ReportAxis} from "./chart-axes";
import {svgNode} from "./shared";

const hour=3600000;
type Bucket=CostParts & {start:number;missing:number;total:number};
const series=[["output","Output","var(--chart-1)"],["input","Input","var(--hourly-input)"],["cache","Cache","var(--hourly-cache)"]] as const;

type Charge={time:number;parts?:CostParts};
function summarize(start:number,events:Charge[],from=-Infinity,to=Infinity):Bucket{
  const bucket={start,output:0,input:0,cache:0,missing:0,total:0};
  for(const {time,parts} of events){
    if(time<from||time>=to)continue;
    if(!parts){bucket.missing++;continue;}
    for(const [key] of series)bucket[key]+=parts[key];
  }
  bucket.total=bucket.output+bucket.input+bucket.cache;
  return bucket;
}

// Index once per refresh. Keep individual charges for partially visible hours.
export function hourlyCosts(requests:RequestCost[]){
  const accounts=new Map<string,Map<number,{events:Charge[];full?:Bucket}>>();
  for(const {authIndex,timestamp,cost} of requests){
    if(!authIndex||!timestamp)continue;
    const time=Date.parse(timestamp);
    if(!Number.isFinite(time))continue;
    const start=time-wall(time)%hour;
    if(!accounts.has(authIndex))accounts.set(authIndex,new Map());
    const hours=accounts.get(authIndex)!;
    if(!hours.has(start))hours.set(start,{events:[]});
    hours.get(start)!.events.push({time,parts:cost.parts});
  }
  return (account:string,from:number,to:number)=>{
    const buckets:Bucket[]=[];
    for(const [start,data] of accounts.get(account)??[]){
      if(start>=to||start+hour<=from)continue;
      const bucket=start>=from&&start+hour<=to
        ? (data.full??=summarize(start,data.events))
        : summarize(start,data.events,from,to);
      if(bucket.total||bucket.missing)buckets.push(bucket);
    }
    return buckets.sort((a,b)=>a.start-b.start);
  };
}

export function hourlyChart(axis:ReportAxis,buckets:Bucket[],weekly:{max:number;ticks:number[];opacity?:Map<number,number>}){
  const svg=svgNode("svg",{class:"hourly-cost",viewBox:"0 0 1000 180",role:"img","aria-label":"Hourly cost in USD by output, uncached input and cache reads and writes"});
  const {left,right,x,start,end}=axis;
  const max=weekly.max/10;
  const y=(value:number)=>168-122*value/max;
  const dollars=new Intl.NumberFormat("en-US",{style:"currency",currency:"USD",minimumFractionDigits:0,maximumSignificantDigits:5});
  const money=(n:number)=>dollars.format(n);
  svg.append(svgNode("text",{x:left,y:19,fill:"var(--foreground)","font-weight":600},"Hourly cost · USD"));
  series.forEach(([,label,color],i)=>{
    const pos=right-235+i*84;
    svg.append(svgNode("rect",{x:pos,y:10,width:10,height:10,rx:2,fill:color}),
      svgNode("text",{x:pos+16,y:20,fill:"var(--muted)"},label));
  });
  const missing=buckets.reduce((n,b)=>n+b.missing,0);
  if(missing)svg.append(svgNode("text",{x:left+150,y:19,fill:"var(--muted)"},"Excluded requests without a cost breakdown · "+missing));
  for(const weeklyTick of weekly.ticks){
    const tick=weeklyTick/10;
    const opacity=weekly.opacity?.get(weeklyTick)??1;
    svg.append(svgNode("text",{x:left-10,y:y(tick)+4,"text-anchor":"end",fill:"var(--muted)",opacity},money(tick)),
      svgNode("line",{x1:left,x2:right,y1:y(tick),y2:y(tick),stroke:"var(--border)","stroke-dasharray":tick?"4 5":"none",opacity}));
  }
  for(const b of buckets){
    if(!b.total)continue;
    const first=Math.max(start,b.start),last=Math.min(end,b.start+hour);
    const a=x(first),width=x(last)-a,gap=Math.min(1,width*.15);
    const label=instant(first)+" – "+instant(last)+" "+zone()+" · "+money(b.total)+" total · "+series.map(([key,title])=>title+" "+money(b[key])).join(" · ");
    const g=svgNode("g",{role:"img","aria-label":label});
    g.append(svgNode("title",{},label),svgNode("rect",{x:a,y:46,width,height:122,fill:"transparent"}));
    let sum=0;
    for(const [key,,fill] of series){
      const bottom=Math.max(46,y(sum));
      sum+=b[key];
      const top=Math.max(46,y(sum));
      if(bottom>top)g.append(svgNode("rect",{x:a+gap/2,width:width-gap,y:top,height:bottom-top,fill}));
    }
    if(b.total>max){
      const center=a+width/2;
      g.append(svgNode("polygon",{points:[center-3,44,center,39,center+3,44].join(" "),fill:"var(--foreground)"}));
    }
    svg.append(g);
  }
  return svg;
}
