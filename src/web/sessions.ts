import {hourZone,local,midnight,nextHour,zone} from "./calendar";
import {numberAxis} from "./chart-axes";
import type { Store } from "../storage/store";
import { dollars } from "./usage";
import { $, compact, full, instant, make, updateChart } from "./shared";

type Day = ReturnType<Store["sessions"]>;
type Event = Day["events"][number];
const hour = 3600000;
const quantity = (n:number, noun:string) => full(n)+" "+noun+(n===1?"":"s");
const clock = (time:number) => instant(time).slice(11);
const label = (id:string) => "#"+id.slice(0,8);

export function groupSessions(events:Event[],bounds:Day["bounds"]={},from=-Infinity,to=Infinity) {
  // The API returns requests in timestamp order.
  const groups = new Map<string,Event[]>();
  for (const event of events) {
    if (!groups.has(event.id)) groups.set(event.id,[]);
    groups.get(event.id)!.push(event);
  }
  return Array.from(groups,([id,requests])=>{
    const {first,last}=bounds[id]??{first:requests[0].time,last:requests.at(-1)!.time};
    const start=Math.max(first,from),latest=Math.min(last,to);
    const parents=[...new Set(requests.flatMap(r=>r.parent && r.parent!==id ? [r.parent] : []))];
    const priced=requests.filter(r=>r.costUsd!=null);
    return {id,requests,start,latest,first,last,row:bounds[id]?.row,before:first<from,after:last>=to,parents,span:last-first,count:requests.length,
      costUsd:priced.length?priced.reduce((sum,r)=>sum+r.costUsd!,0):null,unpriced:requests.length-priced.length,
      tokens:requests.reduce((sum,r)=>sum+r.tokens,0), failures:requests.filter(r=>r.failed).length,
      models:[...new Set(requests.map(r=>r.model))]};
  }).sort((a,b)=>a.start-b.start);
}
type Session = ReturnType<typeof groupSessions>[number];

// Reserve the overnight rows first, even when their first mark is late in the day.
export function packSessions(sessions:Session[],gap:number) {
  const rows:Session[][]=[];
  const pinned=new Map<number,Session>();
  for(const session of sessions){
    if(session.row===undefined)continue;
    while(rows.length<=session.row)rows.push([]);
    pinned.set(session.row,session);
  }
  for(const session of sessions){
    if(session.row!==undefined)continue;
    const row=rows.find((items,index)=>{
      const fixed=pinned.get(index);
      if(fixed&&session.latest+gap>fixed.start&&fixed.latest+gap>session.start)return false;
      return !items.length||items.at(-1)!.latest+gap<=session.start;
    });
    if(row)row.push(session);
    else rows.push([session]);
  }
  for(const [index,session] of pinned){
    rows[index].push(session);
    rows[index].sort((a,b)=>a.start-b.start);
  }
  return rows;
}

function duration(ms:number) {
  if(ms<1000) return ms+"ms";
  const seconds=Math.floor(ms/1000);
  if(seconds<60) return seconds+"s";
  if(seconds<3600) return Math.floor(seconds/60)+"m "+seconds%60+"s";
  return Math.floor(seconds/3600)+"h "+Math.floor(seconds/60)%60+"m";
}

let selected:number|null=null, expanded:string|null=null, date:string|undefined, data:Day|undefined;
let renderedZone="";
export function sessionQuery(){
  const params=new URLSearchParams();
  if(date)params.set("date",date);
  if(local)params.set("timeZone",zone());
  return params.size?"?"+params:"";
}
export function bindSessions(refresh:()=>void) {
  if(typeof ResizeObserver!=="undefined"){
    let pixels=0;
    new ResizeObserver(([entry])=>{
      const next=entry.contentRect.width;
      if(next && next!==pixels){pixels=next;draw();}
    }).observe($("s-packed"));
  }
  function choose(day?:string) {
    date=day; selected=null; expanded=null;
    if(day) $("s-date").value=day;
    refresh();
  }
  $("s-date").onchange=()=>choose($("s-date").value||undefined);
  for(const [id,delta] of [["s-prev",-1],["s-next",1]] as const) {
    $(id).onclick=()=>{
      const current=$("s-date").valueAsNumber;
      if(Number.isFinite(current)) choose(new Date(current+delta*24*hour).toISOString().slice(0,10));
    };
  }
  $("s-latest").onclick=()=>choose();
  $("s-sort").onchange=()=>draw();
  $("s-all").onclick=()=>zoom(null);
}
function zoom(index:number|null) {
  selected=index; expanded=null; draw();
  $("s-lanes").scrollTop=0;
}
export function renderSessions(day:Day) {
  if(day.date!==data?.date||renderedZone!==zone()) {selected=null;expanded=null;}
  renderedZone=zone();
  data=day;
  if($("s-date").value!==day.date) $("s-date").value=day.date;
  draw();
}

function draw() {
  if(!data||renderedZone!==zone())return;
  const {events,date,missing}=data, first=midnight(date),end=midnight(date,1);
  const starts:number[]=[];
  for(let t=first;t<end;t=nextHour(t))starts.push(t);
  const buckets=starts.map(()=>new Set<string>());
  let index=0;
  for(const event of events){
    while(index+1<starts.length&&event.time>=starts[index+1])index++;
    buckets[index]?.add(event.id);
  }
  $("s-hours").style.gridTemplateColumns="repeat("+buckets.length+",1fr)";
  const counts=buckets.map(b=>b.size), peak=numberAxis(Math.max(...counts)).max;
  $("s-coverage").textContent=quantity(new Set(events.map(e=>e.id)).size,"session")+" · "+quantity(events.length,"request")+
    (missing?" · "+full(missing)+" excluded without a session ID":"");
  updateChart("s-hours",JSON.stringify([date,counts,selected]),()=>counts.map((count,i)=>{
    const button=make("button"), bar=make("span",undefined,"session-bar");
    button.dataset.focusKey=String(i);
    const time=starts[i];
    button.title=clock(time).slice(0,5)+" "+hourZone(time)+" · "+quantity(count,"session");
    button.setAttribute("aria-label",button.title);
    button.setAttribute("aria-pressed",String(i===selected));
    button.onclick=()=>zoom(selected===i?null:i);
    bar.style.height=count?"max(3px, "+count/peak*96+"px)":"2px";
    if(!count)bar.classList.add("zero");
    button.append(make("strong",count?compact(count):""),bar,make("span",clock(time).slice(0,2)));
    return button;
  }));
  const start=selected===null?first:starts[selected];
  const width=selected===null?end-first:(starts[selected+1]??end)-start;
  const visible=events.filter(e=>e.time>=start&&e.time<start+width);
  const sessions=groupSessions(visible,data.bounds,start,start+width);
  $("s-compact-panel").hidden=!sessions.length;
  const pixels=$("s-packed").clientWidth||540;
  updateChart("s-packed",JSON.stringify([start,width,pixels,visible,data.bounds]),()=>{
    const rows=packSessions(sessions,8*width/pixels);
    $("s-packed-count").textContent=quantity(sessions.length,"session")+" in "+quantity(rows.length,"row");
    const axis=timeTicks(start,width);
    axis.className="session-axis packed-axis";
    return [axis,...rows.map(items=>{
      const track=make("div",undefined,"session-track packed-track");
      for(const s of items)track.append(packedSession(s,start,width));
      return track;
    })];
  });
  const sort=$("s-sort").value as "start"|"latest"|"count"|"tokens"|"span";
  sessions.sort((a,b)=>sort==="start"?a.first-b.first:sort==="latest"?b.last-a.last:b[sort]-a[sort]||b.last-a.last);
  $("s-all").hidden=selected===null;
  $("s-title").textContent=selected===null?"Full day · "+zone():clock(start).slice(0,5)+" – "+clock(start+width-1).slice(0,5)+" "+hourZone(start);
  $("s-summary").textContent=quantity(sessions.length,"session")+" · "+quantity(visible.length,"request")+" · "+
    compact(sessions.reduce((sum,s)=>sum+s.tokens,0))+" tokens · "+quantity(visible.filter(r=>r.failed).length,"failure");
  updateChart("s-lanes",JSON.stringify([start,width,sort,expanded,visible,data.bounds]),()=>{
    if(!sessions.length)return [make("p","No session activity in this "+(selected===null?"day.":"hour."),"no-results")];
    const axis=make("div",undefined,"session-row session-axis");
    axis.append(make("span","Session / model"),timeTicks(start,width),make("span","Requests"),make("span","Tokens"),make("span","Est. cost · USD"),make("span","Full span"));
    return [axis,...sessions.flatMap(s=>lane(s,start,width))];
  });
}

function timeTicks(start:number,width:number) {
  const ticks=make("span");
  for(let i=0;i<6;i++)ticks.append(make("span",clock(start+i*width/6).slice(0,5)));
  return ticks;
}

function sessionTime(s:Session){
  if(s.before||s.after)return instant(s.first)+" – "+instant(s.last)+" "+zone();
  return clock(s.first)+" – "+clock(s.last)+" "+zone();
}
function continuation(s:Session){
  return (s.before?" continues-before":"")+(s.after?" continues-after":"");
}

function packedSession(s:Session,start:number,width:number) {
  const button=make("button",undefined,"packed-session"+(s.parents.length?" child":"")+continuation(s));
  button.dataset.focusKey=s.id;
  button.style.left=(s.start-start)/width*100+"%";
  const visibleSpan=s.latest-s.start;
  button.style.width=visibleSpan/width*100+"%";
  button.title=[label(s.id),s.models.join(", "),sessionTime(s),duration(s.span),
    quantity(s.count,"request"),quantity(s.failures,"failure"),full(s.tokens)+" tokens"].join(" · ");
  button.setAttribute("aria-label",button.title);
  button.onclick=()=>{
    expanded=s.id;
    draw();
    const row=$("s-lanes").querySelector('[aria-expanded="true"]');
    row.focus({preventScroll:true});
    row.scrollIntoView({block:"center",inline:"nearest"});
  };
  for(const r of s.requests){
    const mark=make("span",undefined,"session-mark"+(r.failed?" failed":""));
    mark.style.left=visibleSpan?(r.time-s.start)/visibleSpan*100+"%":"0";
    button.append(mark);
  }
  return button;
}

function lane(s:Session,start:number,width:number) {
  const row=make("button",undefined,"session-row"+(s.parents.length?" child":""));
  row.dataset.focusKey=s.id;
  row.setAttribute("aria-expanded",String(expanded===s.id));
  row.onclick=()=>{expanded=expanded===s.id?null:s.id;draw();};
  const name=make("span",undefined,"session-name"), track=make("span",undefined,"session-track");
  name.append(make("strong",(s.before?"← ":"")+(s.parents.length?"↳ ":"")+label(s.id)+(s.after?" →":"")),make("small",s.models.join(", ")));
  const band=make("span",undefined,"session-span"+continuation(s));
  band.style.left=(s.start-start)/width*100+"%";
  band.style.width=(s.latest-s.start)/width*100+"%";
  row.title=sessionTime(s);
  track.append(band);
  for(const r of s.requests) {
    const mark=make("span",undefined,"session-mark"+(r.failed?" failed":""));
    mark.style.left=(r.time-start)/width*100+"%";
    mark.title=clock(r.time)+" · "+r.model+" · "+full(r.tokens)+" tokens"+(r.failed?" · Failed":"");
    track.append(mark);
  }
  const cost=make("span",s.costUsd==null?"Unpriced":dollars(s.costUsd)+(s.unpriced?"*":""));
  cost.title=quantity(s.count-s.unpriced,"priced request")+" · "+quantity(s.unpriced,"unpriced request");
  row.append(name,track,make("span",full(s.count)),make("span",compact(s.tokens)),cost,make("span",s.span===0&&s.count===1?"—":duration(s.span)));
  if(expanded!==s.id)return [row];
  const detail=make("div",undefined,"session-detail");
  detail.append(make("strong",sessionTime(s)),
    make("span",s.models.join(", ")),make("span",full(s.tokens)+" tokens"),make("span",quantity(s.failures,"failure")));
  if(s.parents.length)detail.append(make("span","Parent · "+s.parents.map(label).join(", ")));
  return [row,detail];
}
