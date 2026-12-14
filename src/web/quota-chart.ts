import {make,svgNode,full,instant} from "./shared";
import {windowsFor} from "./quota-windows";
export {windowsFor};
export function canConnect(previous:any,point:any){return !!previous&&point.remainingPercent!==null&&previous.remainingPercent!==null&&Date.parse(point.observedAt)-Date.parse(previous.observedAt)<=1.5*Math.max(point.intervalMs,previous.intervalMs)&&Date.parse(point.startAt)<=Date.parse(previous.endAt);}
export function quotaChart(points:any[],title:string,windows:ReturnType<typeof windowsFor>) {
  const panel=make('section',undefined,'panel quota-panel'),head=make('div',undefined,'section-head');
  head.append(make('h2',title,'window-title'),make('span',points.length+' observations · UTC','section-note'));panel.append(head);
  const wrap=make('div',undefined,'quota-chart'),svg=svgNode('svg',{viewBox:'0 0 1000 300',role:'img','aria-label':title+' remaining quota history'});
  const first=Math.min(...windows.map(w=>w.start),Date.parse(points[0].observedAt)),last=Math.max(first+1,...windows.map(w=>w.effectiveEnd),Date.parse(points[points.length-1].observedAt));
  const left=48,right=976,top=18,bottom=254,span=Math.max(1,last-first);
  const x=time=>left+(time-first)/span*(right-left),y=value=>bottom-value/100*(bottom-top);
  for(const value of [0,25,50,75,100]){svg.append(svgNode('line',{x1:left,x2:right,y1:y(value),y2:y(value),stroke:'var(--border)'}),svgNode('text',{x:left-9,y:y(value)+4,'text-anchor':'end',fill:'var(--muted)','font-size':11},value+'%'));}
  for(let index=0;index<=4;index++){const time=first+span*index/4;svg.append(svgNode('text',{x:x(time),y:279,'text-anchor':index===0?'start':index===4?'end':'middle',fill:'var(--muted)','font-size':11},new Date(time).toISOString().slice(5,16).replace('T',' ')));}
  const observedUntil=Date.parse(points[points.length-1].observedAt);
  windows.forEach((window,index)=>{
    const end=window.effectiveEnd;
    if(end<=window.start)return;
    const remaining=time=>100*(window.end-time)/(window.end-window.start);
    const solidEnd=Math.min(end,observedUntil);
    if(solidEnd>=window.start)svg.append(svgNode('line',{x1:x(window.start),x2:x(solidEnd),y1:y(100),y2:y(remaining(solidEnd)),stroke:'var(--destructive)','stroke-width':2}));
    const futureStart=Math.max(window.start,observedUntil);
    if(futureStart<end)svg.append(svgNode('line',{x1:x(futureStart),x2:x(end),y1:y(remaining(futureStart)),y2:y(remaining(end)),stroke:'var(--destructive)','stroke-width':2,'stroke-dasharray':'5 5',opacity:.65}));
    if(index&&window.start===windows[index-1].effectiveEnd){const previous=windows[index-1];const from=100*(previous.end-window.start)/(previous.end-previous.start);svg.append(svgNode('line',{x1:x(window.start),x2:x(window.start),y1:y(Math.max(0,Math.min(100,from))),y2:y(100),stroke:'var(--destructive)','stroke-width':2}));}
  });
  let previous=null;
  for(const point of points){const time=Date.parse(point.observedAt),remaining=point.remainingPercent;if(remaining===null){previous=null;continue;}
    if(canConnect(previous,point)){svg.append(svgNode('line',{x1:x(Date.parse(previous.observedAt)),y1:y(previous.remainingPercent),x2:x(time),y2:y(remaining),stroke:'var(--chart-1)','stroke-width':2.5}));}
    const dot=svgNode('circle',{cx:x(time),cy:y(remaining),r:3,fill:'var(--chart-1)',tabindex:0});dot.dataset.focusKey=JSON.stringify([point.source,point.authIndex,point.scope,point.durationSeconds,point.endAt,point.observedAt]);dot.append(svgNode('title',{},instant(time)+' UTC · '+remaining.toFixed(1)+'% remaining · resets '+(point.resetEstimated?'≈ ':'')+instant(point.endAt)+' · '+(point.source==='response-header'?'Response headers':'Quota API')));svg.append(dot);previous=point;
  }
  wrap.append(svg);panel.append(wrap);return panel;
}
