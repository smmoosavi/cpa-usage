import {absolute,calendarISO,instant,midnight,wall,weekStart,zone} from "./calendar";
import {$,make} from "./shared";

const day=86400000;
const quick=["Last 24 hours","Today","Yesterday","Last 7 days","This week","Last week","Last 30 days","This month"] as const;
const extra=["Last 3 days","Last 2 weeks","Last 4 weeks","Last month","Last 90 days","All time"] as const;
const presets=[...quick,...extra] as const;
const defaultPreset="Last 7 days";
type Preset=typeof presets[number];
type Range={from:number;to:number};

// The Through field is inclusive. Queries use an exclusive upper bound.
export function presetRange(name:Preset,now:number):Range{
  if(name==="Last 24 hours")return {from:now-day,to:now};
  if(name==="All time")return {from:-Infinity,to:Infinity};
  const {from,to}=calendarRange(name,wall(now));
  return {from:absolute(from),to:absolute(to)};
}

function calendarRange(name:Exclude<Preset,"Last 24 hours"|"All time">,now:number){
  const date=new Date(now),today=Math.floor(now/day)*day;
  const week=today-((date.getUTCDay()+7-weekStart)%7)*day;
  const month=(offset:number)=>Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+offset,1);
  switch(name){
    case "Yesterday":return {from:today-day,to:today};
    case "This week":return {from:week,to:week+7*day};
    case "Last week":return {from:week-7*day,to:week};
    case "This month":return {from:month(0),to:month(1)};
    case "Last month":return {from:month(-1),to:month(0)};
    default:{
      const days={"Today":1,"Last 3 days":3,"Last 7 days":7,"Last 2 weeks":14,"Last 4 weeks":28,"Last 30 days":30,"Last 90 days":90}[name];
      return {from:today-(days-1)*day,to:today+day};
    }
  }
}

export function bindRange(prefix:string,changed:()=>void){
  const from=$(prefix+"from"),through=$(prefix+"through"),bar=$(prefix+"ranges");
  const previous=make("button","‹"),next=make("button","›"),detail=make("span",undefined,"range-detail");
  const key="date-range:"+(prefix||"usage");
  let active:Preset|null=from.value||through.value?null:defaultPreset;
  let selection:Range|null=null;
  try{
    const saved=JSON.parse(localStorage.getItem(key)??"null");
    if(presets.includes(saved))active=saved;
    else if(saved&&typeof saved==="object"){
      const start=saved.from===null?-Infinity:saved.from,end=saved.to===null?Infinity:saved.to;
      const valid=(n:number)=>Number.isFinite(n)&&Math.abs(n)<8640000000000000;
      if((saved.from===null||valid(start))&&(saved.to===null||valid(end))&&start<end){
        active=null;
        // Older versions saved calendar dates as UTC midnight timestamps.
        if(saved.exact||start%day||end%day)selection={from:start,to:end};
        else {
          from.value=Number.isFinite(start)?new Date(start).toISOString().slice(0,10):"";
          through.value=Number.isFinite(end)?new Date(end-1).toISOString().slice(0,10):"";
        }
      }
    }
  }catch{} // Storage may be unavailable in private browsing.
  function commit(notify=true){
    const range=current();
    if(active||range.from<range.to){
      const saved=selection?{...selection,exact:true}:{from:Date.parse(from.value),to:Date.parse(through.value)+day};
      try{localStorage.setItem(key,JSON.stringify(active??saved));}catch{}
    }
    if(notify)changed();
  }
  function choose(name:Preset){
    active=name;
    commit();
  }
  const buttons=quick.map(name=>{
    const button=make("button",name==="Last 24 hours"?"Last 24h":name);
    button.onclick=()=>choose(name);
    return button;
  });
  const more=make("select");
  more.setAttribute("aria-label","More date ranges");
  const placeholder=make("option","More");
  placeholder.value="";
  placeholder.disabled=true;
  more.append(placeholder);
  for(const name of extra)more.append(make("option",name));
  more.onchange=()=>choose(more.value);
  const arrows=make("div",undefined,"range-arrows");
  for(const [button,direction,label] of [[previous,-1,"Previous range"],[next,1,"Next range"]] as const){
    button.setAttribute("aria-label",label);
    button.title=label;
    button.onclick=()=>{
      const range=current();
      if(!Number.isFinite(range.to-range.from)||range.to<=range.from)return;
      if(active==="Last 24 hours"||selection&&!active){
        const delta=direction*(range.to-range.from);
        selection={from:range.from+delta,to:range.to+delta};
      }else{
        const delta=direction*(Date.parse(through.value)-Date.parse(from.value)+day);
        for(const field of [from,through])field.value=new Date(Date.parse(field.value)+delta).toISOString().slice(0,10);
        selection=null;
      }
      active=null;
      commit();
    };
    arrows.append(button);
  }
  bar.append(arrows,...buttons,more,detail);

  function current():Range{
    return selection??{
      from:from.value?midnight(from.value):-Infinity,
      to:through.value?midnight(through.value,1):Infinity,
    };
  }

  function read():Range{
    if(active)selection=presetRange(active,Date.now());
    if(selection){
      const date=(n:number)=>Number.isFinite(n)?calendarISO(n).slice(0,10):"";
      from.value=date(selection.from);
      through.value=date(selection.to-1);
    }
    const range=current();
    const {from:start,to:end}=range;
    previous.disabled=next.disabled=!Number.isFinite(end-start)||end<=start;
    buttons.forEach((button,i)=>button.setAttribute("aria-pressed",String(active===quick[i])));
    const selected=extra.find(name=>name===active)??"";
    more.value=selected;
    more.dataset.active=String(!!selected);
    detail.hidden=!selection||previous.disabled||!(wall(start)%day||wall(end)%day);
    detail.textContent=detail.hidden?"":instant(start)+" – "+instant(end)+" "+zone();
    return range;
  }
  function manual(){
    active=null;selection=null;
    commit();
  }
  from.onchange=through.onchange=manual;
  read();
  function pan(delta:number){
    const {from,to}=current();
    if(!Number.isFinite(to-from)||to<=from)return;
    active=null;
    selection={from:from+delta,to:to+delta};
    commit(false);
    return read();
  }
  return {read,pan,reset:()=>choose(defaultPreset)};
}
