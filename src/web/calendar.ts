const weekdays=["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
const storageKey="report-calendar";
export let local=false,weekStart=1;
try{
  const saved=JSON.parse(localStorage.getItem(storageKey)??"null");
  local=saved?.local===true;
  if(Number.isInteger(saved?.weekStart)&&weekdays[saved.weekStart])weekStart=saved.weekStart;
}catch{}

const browserZone=Intl.DateTimeFormat().resolvedOptions().timeZone;
export const zone=()=>local?browserZone:"UTC";

// Calendar arithmetic uses wall-clock fields on a UTC scale. Convert back to
// instants at each boundary, since the offset can change within a range.
export function wall(time:number){
  return local?time-new Date(time).getTimezoneOffset()*60000:time;
}
export function absolute(time:number){
  if(!local)return time;
  const d=new Date(time);
  return new Date(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate(),d.getUTCHours(),d.getUTCMinutes(),d.getUTCSeconds(),d.getUTCMilliseconds()).getTime();
}
export const calendarISO=(time:number)=>new Date(wall(time)).toISOString();
export const instant=(value:string|number)=>calendarISO(new Date(value).getTime()).replace("T"," ").slice(0,19);
export const midnight=(date:string,days=0)=>absolute(Date.parse(date)+days*86400000);

export function bindCalendar(changed:()=>void){
  const mode=document.getElementById("time-mode") as HTMLSelectElement;
  const start=document.getElementById("week-start") as HTMLSelectElement;
  const localOption=document.getElementById("local-option")!;
  localOption.textContent="Local ("+browserZone+")";
  weekdays.forEach((name,index)=>{
    const option=document.createElement("option");
    option.value=String(index);option.textContent=name;start.append(option);
  });
  mode.value=local?"local":"utc";
  start.value=String(weekStart);
  function labels(){
    document.querySelectorAll?.("[data-zone]").forEach(node=>node.textContent=zone());
  }
  labels();
  mode.onchange=start.onchange=()=>{
    local=mode.value==="local";
    weekStart=Number(start.value);
    try{localStorage.setItem(storageKey,JSON.stringify({local,weekStart}));}catch{}
    labels();
    changed();
  };
}

// Show the offset when the same wall-clock hour occurs twice.
export function hourZone(time:number){
  if(local&&(wall(time-3600000)===wall(time)||wall(time+3600000)===wall(time))){
    const minutes=-new Date(time).getTimezoneOffset();
    return zone()+" (UTC"+(minutes<0?"-":"+")+String(Math.floor(Math.abs(minutes)/60)).padStart(2,"0")+":"+String(Math.abs(minutes)%60).padStart(2,"0")+")";
  }
  return zone();
}

// A repeated hour gets its own bucket. A partial hour ends at the next
// wall-clock hour, including in zones with half-hour daylight changes.
export function nextHour(time:number){
  const hour=3600000,elapsed=time+hour;
  if(!local||wall(elapsed)%hour===0)return elapsed;
  return absolute((Math.floor(wall(time)/hour)+1)*hour);
}
