import {wall,absolute,weekStart,calendarISO} from "./calendar";
import {svgNode} from "./shared";

export function numberAxis(maximum:number){
  const limit=maximum>0?maximum:1;
  const target=limit/4;
  const unit=10**Math.floor(Math.log10(target));
  const step=[1,2,2.5,5,10].map(n=>n*unit)
    .reduce((a,b)=>Math.abs(a-target)<Math.abs(b-target)?a:b);
  // Remove floating-point noise before rounding up an exact tick.
  const count=Math.ceil(Number((limit/step).toPrecision(14)));
  const ticks=Array.from({length:count+1},(_,i)=>Number((i*step).toPrecision(14)));
  return {max:ticks[count],ticks};
}

const second=1000,minute=60*second,hour=60*minute,day=24*hour,week=7*day;
const intervals=[
  1,2,5,10,20,50,100,200,500,
  ...[second,minute].flatMap(unit=>[1,2,5,10,15,30].map(n=>n*unit)),
  ...[1,2,3,4,6,12].map(n=>n*hour),
  day,2*day,3*day,week,2*week,
];

export function timeAxis(first:number,last:number){
  const offset=wall(first)-first;
  // Sub-day ticks advance in elapsed time, including across a repeated hour.
  const calendar=last-first>=3*day;
  first+=offset;
  last=calendar?wall(last):last+offset;
  const target=Math.max(1,last-first)/4;
  const ticks:number[]=[];
  if(target>21*day){
    // Step in calendar months so variable month lengths and leap years stay aligned.
    const months=target/(30.4375*day);
    const step=months>=12?12*Math.round(months/12):
      [1,2,3,6,12].reduce((a,b)=>Math.abs(a-months)<Math.abs(b-months)?a:b);
    const date=new Date(first);
    const index=date.getUTCFullYear()*12+date.getUTCMonth();
    let month=Math.floor(index/step)*step;
    do{
      ticks.push(Date.UTC(Math.floor(month/12),month%12,1));
      month+=step;
    }while(ticks.at(-1)!<last);
  }else{
    const step=intervals.reduce((a,b)=>Math.abs(a-target)<Math.abs(b-target)?a:b);
    const origin=step>=week?((weekStart+3)%7)*day:0; // The Unix epoch was a Thursday.
    const start=origin+Math.floor((first-origin)/step)*step;
    const count=Math.ceil((last-start)/step);
    for(let i=0;i<=count;i++)ticks.push(start+i*step);
  }
  return ticks.map(t=>calendar?absolute(t):t-offset);
}

// Include observations outside active windows, such as idle quota readings.
export function reportAxis(windows:{start:number;end:number;effectiveEnd?:number}[],points:{observedAt:string}[]=[],from=-Infinity,to=Infinity){
  let first=Infinity,last=-Infinity;
  for(const window of windows){
    first=Math.min(first,window.start);
    last=Math.max(last,window.effectiveEnd??window.end);
  }
  for(const point of points){
    const time=Date.parse(point.observedAt);
    first=Math.min(first,time);
    last=Math.max(last,time);
  }
  // Explicit filters fix the viewport. Only round unbounded edges outward.
  if(Number.isFinite(from))first=from;
  if(Number.isFinite(to))last=to;
  const aligned=timeAxis(first,Math.max(first+1,last));
  const start=Number.isFinite(from)?from:aligned[0],end=Number.isFinite(to)?to:aligned.at(-1)!;
  // Leave room for the edge labels when a round tick falls near a boundary.
  const margin=(end-start)/7;
  const ticks=[start,...aligned.filter(t=>t>start+margin&&t<end-margin),end];
  const left=90,right=976;
  const x=(time:number)=>left+(time-start)/(end-start)*(right-left);
  return {ticks,left,right,x,start,end,step:aligned[1]-aligned[0],through:end===to&&wall(end)%day===0};
}

export type ReportAxis=ReturnType<typeof reportAxis>;

export function drawTimeAxis(svg:SVGElement,{ticks,x,start,end,step,through}:ReportAxis){
  for(const time of ticks){
    const lastDay=through&&time===end;
    const iso=calendarISO(lastDay?time-1:time);
    let label:string;
    if(step>=28*day)label=iso.slice(0,time===start||time===end?10:7);
    else if(step>=day&&!lastDay)label=iso.slice(5,10);
    else if(step>=minute)label=iso.slice(5,16).replace("T"," ");
    else label=iso.slice(11,step>=second?19:23);
    svg.append(svgNode("text",{x:x(time),y:279,"text-anchor":time===start?"start":time===end?"end":"middle",fill:"var(--muted)","font-size":11},label));
  }
}
