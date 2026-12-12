import {$,make} from "./shared";
import {renderUsage} from "./usage";
import {renderQuota} from "./quota";

let offset=0,revision=0,controller:AbortController|null=null;
const view=()=>location.pathname==="/quota"?"quota":"usage";
const time=(value:string|null)=>value?new Date(value).toLocaleString():"Not yet";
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
  $("collector-status").replaceChildren(health("Usage",status.usage),health("Quota",status.quota));
  $("account-status").replaceChildren(...status.accounts.filter((account:any)=>!$("q-account").value||account.authIndex===$("q-account").value).map((account:any)=>health(account.name,account)));
  $("history-warnings").hidden=!status.history?.lastError;$("warnings").textContent=status.history?.lastError??"";
}
function query(prefix=""){
  const params=new URLSearchParams(),from=$(prefix+"from").value,through=$(prefix+"through").value;
  if(from)params.set("from",new Date(from+"T00:00:00Z").toISOString());
  if(through)params.set("to",new Date(Date.parse(through+"T00:00:00Z")+86400000).toISOString());
  for(const key of prefix?["account","kind","scope"]:["model","provider","status","search"]){const value=$(prefix+key).value;if(value)params.set(key,value);}
  return params;
}
async function json(path:string,signal:AbortSignal){const response=await fetch(path,{signal,cache:"no-store"});if(!response.ok){let detail="Could not refresh data";try{detail=(await response.json()).error??detail;}catch{}throw new Error(detail);}return response.json();}
async function refresh(){
  const current=++revision;controller?.abort();controller=new AbortController();const signal=controller.signal;
  try{
    if(view()==="usage"){
      const filter=query(),requests=new URLSearchParams(filter);requests.set("limit","50");requests.set("offset",String(offset));
      const [summary,rows,status]=await Promise.all([json("/api/usage/summary?"+filter,signal),json("/api/usage/requests?"+requests,signal),json("/api/status",signal)]);
      if(current!==revision)return;
      if(offset>0&&offset>=rows.total){offset=Math.max(0,Math.floor((rows.total-1)/50)*50);void refresh();return;}
      renderUsage(summary,rows,offset);renderStatus(status);
    }else{
      const [history,choices,status]=await Promise.all([json("/api/quota/history?"+query("q-"),signal),json("/api/quota/accounts",signal),json("/api/status",signal)]);
      if(current!==revision)return;renderQuota(history,choices);renderStatus(status);
    }
    $("message").hidden=true;$("updated").textContent="Updated "+new Date().toLocaleTimeString();
  }catch(error){if(current!==revision||signal.aborted)return;$("message").hidden=false;$("message").textContent=(error instanceof Error?error.message:"Refresh failed")+". Retrying automatically; previous data remains visible.";$("updated").textContent="Unable to refresh";}
}
function show(){const quota=view()==="quota";$("quota-view").hidden=!quota;$("usage-view").hidden=quota;for(const name of ["usage","quota"]){if(name===view())$(name+"-tab").setAttribute("aria-current","page");else $(name+"-tab").removeAttribute("aria-current");}void refresh();}
for(const name of ["usage","quota"])$(name+"-tab").onclick=(event:MouseEvent)=>{if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;event.preventDefault();history.pushState(null,"","/"+name);show();};
window.addEventListener("popstate",show);
for(const id of ["model","provider","status","from","through"])$(id).onchange=()=>{offset=0;void refresh();};
for(const id of ["q-account","q-kind","q-scope","q-from","q-through"])$(id).onchange=()=>void refresh();
let debounce:ReturnType<typeof setTimeout>;$("search").oninput=()=>{offset=0;revision++;controller?.abort();clearTimeout(debounce);debounce=setTimeout(()=>void refresh(),200);};
$("usage-reset").onclick=()=>{for(const id of ["model","provider","status","from","through","search"])$(id).value="";offset=0;void refresh();};
$("quota-reset").onclick=()=>{for(const id of ["q-account","q-kind","q-scope","q-from","q-through"])$(id).value="";void refresh();};
$("previous").onclick=()=>{offset=Math.max(0,offset-50);void refresh();};$("next").onclick=()=>{offset+=50;void refresh();};$("refresh").onclick=()=>void refresh();
function theme(value:string){document.documentElement.dataset.theme=value;$("theme").textContent=value==="dark"?"Light mode":"Dark mode";try{localStorage.setItem("theme",value);}catch{}}
let preferred;try{preferred=localStorage.getItem("theme");}catch{}
theme(preferred==="dark"||preferred==="light"?preferred:matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light");$("theme").onclick=()=>theme(document.documentElement.dataset.theme==="dark"?"light":"dark");
setInterval(()=>void refresh(),10000);show();
