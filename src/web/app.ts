import {bindWeeklyPan} from "./weekly-pan";
import {renderWeekly} from "./weekly";
import {reportReader} from "./reports";
import {quotaChoices} from "../models/quota-choices";
import {changeReader} from "./changes";
import {bindCalendar,instant,local,zone} from "./calendar";
import {bindRange} from "./date-range";
import {renderSessions,bindSessions,sessionQuery} from "./sessions";
import {$,make} from "./shared";
import {renderUsage} from "./usage";
import {renderQuota} from "./quota";
import {renderValue} from "./value";

let offset=0,revision=0,refreshing=false,controller:AbortController|null=null;
const view=()=>location.pathname==="/weekly"?"weekly":location.pathname==="/sessions"?"sessions":location.pathname==="/value"?"value":location.pathname==="/quota"?"quota":"usage";
const time=(value:string|null)=>value?instant(value)+" "+zone():"Not yet";
function health(label:string,state:any){
  const enabled=state.enabled!==false;
  const node=make("div",undefined,"health"+(enabled&&(state.stale||state.lastError)?" warning":""));
  const status=!enabled?"Collection disabled":state.running?"Collecting":state.lastError?"Needs attention":state.stale?"Stale":"Up to date";
  const quota="lastObservedAt" in state;
  node.append(make("strong",label+" · "+status),make("small",(quota?"Last API success: ":"Last success: ")+time(state.lastSuccess)),make("small","Next attempt: "+(!enabled?"Not scheduled":state.running?"In progress":time(state.nextAttempt))));
  if(quota)node.append(make("small","Latest quota observation: "+time(state.lastObservedAt)));
  if(enabled||quota)node.append(make("small","Freshness: "+(state.stale?"Stale":"Current"),state.stale?"error-text":undefined));
  if(state.lastError)node.append(make("small",state.lastError,"error-text"));return node;
}
function renderStatus(status:any){
  const events=status.authEvents??[];
  $("auth-history").hidden=!events.length;
  $("auth-events").replaceChildren(...events.map((event:any)=>{
    const account=status.accounts.find((a:any)=>a.authIndex===event.account);
    return make("p",[time(event.timestamp),account?.name??event.account??"Unknown account",event.operation,"HTTP "+event.status,event.code].filter(Boolean).join(" · "));
  }));
  $("collector-status").replaceChildren(health("Usage",status.usage),health("Quota",status.quota));
  $("account-status").replaceChildren(...status.accounts.filter((account:any)=>!$("q-account").value||account.authIndex===$("q-account").value).map((account:any)=>health(account.name,account)));
  $("history-warnings").hidden=!status.history?.lastError;$("warnings").textContent=status.history?.lastError??"";
}
function query(){
  const params=new URLSearchParams();
  const {from,to}=usageRange.read();
  if(Number.isFinite(from))params.set("from",new Date(from).toISOString());
  if(Number.isFinite(to))params.set("to",new Date(to).toISOString());
  for(const key of ["model","provider","status","search"]){const value=$(key).value;if(value)params.set(key,value);}
  return params;
}
async function json(path:string,signal:AbortSignal){const response=await fetch(path,{signal,cache:"no-cache"});if(!response.ok){let detail="Could not refresh data";try{detail=(await response.json()).error??detail;}catch{}throw new Error(detail);}return response.json();}
const usageSummary=reportReader(),usageRequests=reportReader(),sessionReport=reportReader();
const quotaHistory=changeReader("/api/quota/history","observedAt");
const valueCosts=changeReader("/api/usage/costs","timestamp");
async function refresh(){
  if(document.hidden||window.navigator?.onLine===false)return;
  const current=++revision;controller?.abort();controller=new AbortController();const signal=controller.signal;
  refreshing=true;
  try{
    if(view()==="usage"){
      const filter=query(),requests=new URLSearchParams(filter);requests.set("limit","50");requests.set("offset",String(offset));
      if(local)filter.set("timeZone",zone());
      const [summary,rows,status]=await Promise.all([usageSummary("/api/usage/summary?"+filter,signal),usageRequests("/api/usage/requests?"+requests,signal),json("/api/status",signal)]);
      if(current!==revision)return;
      if(offset>0&&offset>=rows.total){offset=Math.max(0,Math.floor((rows.total-1)/50)*50);void refresh();return;}
      renderUsage(summary,rows,offset);renderStatus(status);
    }else if(view()==="sessions"){
      const [data,status]=await Promise.all([sessionReport("/api/usage/sessions"+sessionQuery(),signal),json("/api/status",signal)]);
      if(current!==revision)return;
      renderSessions(data);renderStatus(status);
    }else if(view()==="weekly"){
      const {from,to}=weeklyRange.read();
      if(from>=to)throw new Error("From must be earlier than through");
      const [history,requests,status]=await Promise.all([quotaHistory(signal),valueCosts(signal),json("/api/status",signal)]);
      if(current!==revision)return;
      const range=weeklyRange.read();
      drawWeekly=renderWeekly(history,requests,range.from,range.to);renderStatus(status);
    }else if(view()==="value"){
      const {from,to}=valueRange.read();
      if(from>=to)throw new Error("From must be earlier than through");
      // Keep complete reset boundaries and only the request fields used by estimateWindows.
      const [history,requests,status]=await Promise.all([quotaHistory(signal),valueCosts(signal),json("/api/status",signal)]);
      const points=history.filter(point=>(!$("v-account").value||point.authIndex===$("v-account").value)&&(!$("v-kind").value||point.kind===$("v-kind").value));
      if(current!==revision)return;renderValue(points,requests,quotaChoices(history),from,to);renderStatus(status);
    }else{
      // Hidden observations can establish a refill just outside the selected dates.
      const account=$("q-account").value,kind=$("q-kind").value,scope=$("q-scope").value;
      const {from,to}=quotaRange.read();
      if(from>=to)throw new Error("From must be earlier than through");
      const [history,status]=await Promise.all([quotaHistory(signal),json("/api/status",signal)]);
      if(current!==revision)return;
      const points=history.filter(point=>(!account||point.authIndex===account)&&(!kind||point.kind===kind)&&(!scope||point.scope===scope));
      renderQuota({points},quotaChoices(history),from,to);renderStatus(status);
    }
    $("message").hidden=true;$("updated").textContent="Updated "+instant(Date.now()).slice(11)+" "+zone();
  }catch(error){if(current!==revision||signal.aborted)return;$("message").hidden=false;$("message").textContent=(error instanceof Error?error.message:"Refresh failed")+". Retrying automatically; previous data remains visible.";$("updated").textContent="Unable to refresh";}
  finally{if(current===revision){controller?.abort();refreshing=false;}}
}
function show(){for(const name of ["usage","quota","weekly","value","sessions"]){$(name+"-view").hidden=name!==view();if(name===view())$(name+"-tab").setAttribute("aria-current","page");else $(name+"-tab").removeAttribute("aria-current");}void refresh();}
for(const name of ["usage","quota","weekly","value","sessions"])$(name+"-tab").onclick=(event:MouseEvent)=>{if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;event.preventDefault();history.pushState(null,"","/"+name);show();};
window.addEventListener("popstate",show);
bindSessions(refresh);
const usageRange=bindRange("",()=>{offset=0;void refresh();});
const quotaRange=bindRange("q-",refresh);
const weeklyRange=bindRange("w-",refresh);
let drawWeekly:ReturnType<typeof renderWeekly>|undefined;
bindWeeklyPan($("weekly-charts"),weeklyRange,(from,to)=>drawWeekly?.(from,to,true));
const valueRange=bindRange("v-",refresh);
bindCalendar(()=>{offset=0;void refresh();});
for(const id of ["model","provider","status"])$(id).onchange=()=>{offset=0;void refresh();};
for(const id of ["q-account","q-kind","q-scope"])$(id).onchange=()=>void refresh();
$("w-account").onchange=()=>void refresh();
$("weekly-reset").onclick=()=>{$("w-account").value="";weeklyRange.reset();};
for(const id of ["v-account","v-kind"])$(id).onchange=()=>void refresh();
let debounce:ReturnType<typeof setTimeout>;$("search").oninput=()=>{offset=0;revision++;controller?.abort();refreshing=false;clearTimeout(debounce);debounce=setTimeout(()=>void refresh(),200);};
$("usage-reset").onclick=()=>{for(const id of ["model","provider","status","search"])$(id).value="";usageRange.reset();};
$("quota-reset").onclick=()=>{for(const id of ["q-account","q-kind","q-scope"])$(id).value="";quotaRange.reset();};
$("value-reset").onclick=()=>{for(const id of ["v-account","v-kind"])$(id).value="";valueRange.reset();};
$("previous").onclick=()=>{offset=Math.max(0,offset-50);void refresh();};$("next").onclick=()=>{offset+=50;void refresh();};$("refresh").onclick=()=>void refresh();
function theme(value:string){document.documentElement.dataset.theme=value;$("theme").textContent=value==="dark"?"Light mode":"Dark mode";try{localStorage.setItem("theme",value);}catch{}}
let preferred;try{preferred=localStorage.getItem("theme");}catch{}
theme(preferred==="dark"||preferred==="light"?preferred:matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light");$("theme").onclick=()=>theme(document.documentElement.dataset.theme==="dark"?"light":"dark");
function pause(){revision++;controller?.abort();refreshing=false;}
window.addEventListener("offline",pause);
document.addEventListener?.("visibilitychange",()=>{
  if(document.hidden)pause();
  else void refresh();
});
window.addEventListener("online",()=>{if(!refreshing)void refresh();});
// History is indexed each minute. Usage headers can change quota between API polls.
setInterval(()=>{if(!document.hidden&&!refreshing)void refresh();},60000);
show();
