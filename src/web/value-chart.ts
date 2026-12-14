import type {WindowValue} from "./value";
import {make,svgNode,instant} from "./shared";

export function valueChart(rows:WindowValue[]){
  const ordered=[...rows].sort((a,b)=>a.start-b.start),latest=ordered.at(-1)!;
  const title=latest.name+" · "+latest.kind;
  const panel=make("section",undefined,"panel quota-panel"),head=make("div",undefined,"section-head");
  head.append(make("h2",title,"window-title"),make("span","Full allowance value · USD · UTC","section-note"));panel.append(head);
  const wrap=make("div",undefined,"quota-chart"),svg=svgNode("svg",{viewBox:"0 0 1000 300",role:"img","aria-label":title+" estimated allowance value over time"});
  const first=ordered[0].start,last=ordered.reduce((end,row)=>Math.max(end,row.effectiveEnd??row.end),first+1);
  const maximum=ordered.reduce((max,row)=>Math.max(max,row.usd??0,row.upperUsd??0),0),scale=maximum>0?maximum*1.1:1;
  const left=90,right=976,top=22,bottom=250;
  const x=(time:number)=>left+(time-first)/Math.max(1,last-first)*(right-left),y=(usd:number)=>bottom-usd/scale*(bottom-top);
  const money=(usd:number)=>new Intl.NumberFormat(undefined,{style:"currency",currency:"USD",maximumFractionDigits:2}).format(usd);
  for(let i=0;i<=4;i++){
    const value=scale*i/4;
    svg.append(svgNode("line",{x1:left,x2:right,y1:y(value),y2:y(value),stroke:"var(--border)"}),svgNode("text",{x:left-8,y:y(value)+4,"text-anchor":"end",fill:"var(--muted)","font-size":11},money(value)));
    const time=first+(last-first)*i/4;
    svg.append(svgNode("text",{x:x(time),y:279,"text-anchor":i===0?"start":i===4?"end":"middle",fill:"var(--muted)","font-size":11},new Date(time).toISOString().slice(5,16).replace("T"," ")));
  }
  const shade=(start:number,end:number)=>svgNode("rect",{x:x(start),y:top,width:Math.max(1,x(end)-x(start)),height:bottom-top,fill:"var(--muted)",opacity:.08});
  ordered.forEach((row,index)=>{
    // Early resets end the previous segment; gaps are never interpolated.
    const end=Math.min(row.effectiveEnd??row.end,ordered[index+1]?.start??row.end);
    const next=ordered[index+1];
    if(next&&end<next.start){
      const gap=shade(end,next.start);
      gap.append(svgNode("title",{},instant(end)+" – "+instant(next.start)+" UTC · No active window observed"));
      svg.append(gap);
    }
    if(end<=row.start)return;
    const bounds=row.lowerUsd===null?"":" · Rounding bounds: "+money(row.lowerUsd)+" to "+(row.upperUsd===null?"no finite upper bound":money(row.upperUsd))+" (assumes nearest 1 pp)";
    const label=instant(row.start)+" – "+instant(end)+" UTC · "+(row.usd===null?"Unestimated: "+row.reason:money(row.usd)+" full allowance"+bounds+" · "+money(row.cost)+" matched cost · "+row.consumed.toFixed(2)+" pp consumed");
    const group=svgNode("g",{tabindex:0,role:"img","aria-label":label});
    group.dataset.focusKey=JSON.stringify([row.account,row.kind,row.start,row.end]);group.append(svgNode("title",{},label));
    if(row.usd===null){
      group.append(shade(row.start,end));
    }else{
      if(row.lowerUsd!==null){
        const bandTop=row.upperUsd===null?top:y(row.upperUsd),bandBottom=y(row.lowerUsd);
        group.append(svgNode("rect",{x:x(row.start),y:bandTop,width:Math.max(1,x(end)-x(row.start)),height:Math.max(0,bandBottom-bandTop),fill:"var(--chart-1)",opacity:.18}));
        if(row.upperUsd===null)group.append(svgNode("line",{x1:x(row.start),x2:x(end),y1:top,y2:top,stroke:"var(--chart-1)","stroke-width":2,"stroke-dasharray":"3 2"}));
      }
      group.append(svgNode("line",{x1:x(row.start),x2:x(end),y1:y(row.usd),y2:y(row.usd),stroke:"transparent","stroke-width":16}),svgNode("line",{x1:x(row.start),x2:x(end),y1:y(row.usd),y2:y(row.usd),stroke:"var(--chart-1)","stroke-width":3}),svgNode("circle",{cx:x((row.start+end)/2),cy:y(row.usd),r:3,fill:"var(--chart-1)"}));
    }
    svg.append(group);
  });
  wrap.append(svg);panel.append(wrap);
  panel.append(make("p",maximum===0&&ordered.every(row=>row.usd===null)?"No estimated windows yet. Gray marks gaps between windows and windows without estimates.":"Lines show estimated full value; green bands show rounding bounds assuming nearest 1 pp (±0.5 pp per observation). A dashed top edge means no finite upper bound. Gray marks gaps between windows and windows without estimates. Hover or focus for details. Bounds cover rounding only, not missing usage or pricing uncertainty.","muted value-chart-note"));
  return panel;
}
