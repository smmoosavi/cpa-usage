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
  const date=new Date(now),today=Math.floor(now/day)*day;
  const monday=today-((date.getUTCDay()+6)%7)*day;
  const month=(offset:number)=>Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+offset,1);
  switch(name){
    case "Last 24 hours":return {from:now-day,to:now};
    case "All time":return {from:-Infinity,to:Infinity};
    case "Yesterday":return {from:today-day,to:today};
    case "This week":return {from:monday,to:monday+7*day};
    case "Last week":return {from:monday-7*day,to:monday};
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
        selection={from:start,to:end};
      }
    }
  }catch{} // Storage may be unavailable in private browsing.
  function commit(){
    const range=current();
    if(active||range.from<range.to){
      try{localStorage.setItem(key,JSON.stringify(active??range));}catch{}
    }
    changed();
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
      const {from,to}=current(),delta=direction*(to-from);
      if(!Number.isFinite(delta)||to<=from)return;
      active=null;
      selection={from:from+delta,to:to+delta};
      commit();
    };
    arrows.append(button);
  }
  bar.append(arrows,...buttons,more,detail);

  function current():Range{
    return selection??{
      from:from.value?Date.parse(from.value+"T00:00:00Z"):-Infinity,
      to:through.value?Date.parse(through.value+"T00:00:00Z")+day:Infinity,
    };
  }

  function read():Range{
    if(active)selection=presetRange(active,Date.now());
    if(selection){
      const date=(n:number)=>Number.isFinite(n)?new Date(n).toISOString().slice(0,10):"";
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
    const stamp=(time:number)=>new Date(time).toISOString().slice(0,19).replace("T"," ");
    detail.hidden=!selection||previous.disabled||!(start%day||end%day);
    detail.textContent=detail.hidden?"":stamp(start)+" – "+stamp(end)+" UTC";
    return range;
  }
  function manual(){
    active=null;selection=null;
    commit();
  }
  from.onchange=through.onchange=manual;
  read();
  return {read,reset:()=>choose(defaultPreset)};
}
