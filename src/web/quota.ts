import {$,make,full,instant,cards,options,updateChart,reportOrder} from "./shared";
import {quotaChart,windowsFor} from "./quota-chart";
export function renderQuota(data:any,choices:any){
  options("q-account",choices.accounts.map((account:any)=>({value:account.authIndex,label:account.name})),"All accounts");
  options("q-kind",choices.kinds.map((value:string)=>({value,label:value})),"All windows");options("q-scope",choices.scopes.map((scope:any)=>({value:scope.id,label:scope.label})),"All scopes");
  const groups=new Map<string,any[]>();for(const point of data.points){const key=JSON.stringify([point.authIndex,point.scope,point.durationSeconds]);if(!groups.has(key))groups.set(key,[]);groups.get(key)!.push(point);}
  const identity=(rows:any[])=>{const point=rows.at(-1);return {name:point.accountName,account:point.authIndex,kind:point.kind,scope:point.scope};};
  const ordered=[...groups.values()].sort((a,b)=>reportOrder(identity(a),identity(b)));
  updateChart("quota-charts",JSON.stringify(data.points),()=>ordered.length?ordered.map(rows=>{const latest=rows.at(-1);return quotaChart(rows,latest.accountName+" · "+latest.scopeLabel+" · "+latest.kind);}):[make("p","No quota observations match this selection yet.","notice")]);
  $("windows").replaceChildren();let count=0;
  for(const rows of ordered){
    const latest=rows.at(-1),windows=windowsFor(rows);count+=windows.length;
    windows.forEach((window:any,index:number)=>{const latest=window.points.at(-1),tr=make("tr"),previous=windows[index-1],delta=previous?window.start-previous.end:0,transition=!previous?"First observed":Math.abs(delta)<1000?"Continuous":delta<0?"Early reset":"Delayed start",headers=window.points.filter((point:any)=>point.source==="response-header").length;for(const value of [latest.accountName+" / "+latest.scopeLabel,latest.kind,instant(window.start),instant(window.end),latest.remainingPercent===null?"Unknown":latest.remainingPercent.toFixed(1)+"%",full(window.points.length),`${headers} headers · ${window.points.length-headers} API`,transition])tr.append(make("td",value));$("windows").append(tr);});
  }
  if(!data.points.length){const tr=make("tr"),td=make("td","No observed windows.","no-results");td.colSpan=8;tr.append(td);$("windows").append(tr);}
  const latest=data.points.at(-1);cards("quota-cards",[["Accounts",full(new Set(data.points.map((point:any)=>point.authIndex)).size)],["Observed windows",full(count)],["Quota observations",full(data.points.length)],["Last observation",latest?instant(latest.observedAt)+" UTC":"—"]]);
}
