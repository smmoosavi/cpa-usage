import {zone} from "./calendar";
import {reportAxis} from "./chart-axes";
import {$,make,full,instant,cards,options,updateChart,reportOrder} from "./shared";
import {quotaChart,windowsFor} from "./quota-chart";
export function renderQuota(data:any,choices:any,from=-Infinity,to=Infinity){
  options("q-account",choices.accounts.map((account:any)=>({value:account.authIndex,label:account.name})),"All accounts");
  options("q-kind",choices.kinds.map((value:string)=>({value,label:value})),"All windows");options("q-scope",choices.scopes.map((scope:any)=>({value:scope.id,label:scope.label})),"All scopes");
  const groups=new Map<string,any[]>();for(const point of data.points){const key=JSON.stringify([point.authIndex,point.scope,point.durationSeconds]);if(!groups.has(key))groups.set(key,[]);groups.get(key)!.push(point);}
  const identity=(rows:any[])=>{const point=rows.at(-1);return {name:point.accountName,account:point.authIndex,kind:point.kind,scope:point.scope};};
  const visible=(point:any)=>Date.parse(point.observedAt)>=from&&Date.parse(point.observedAt)<to;
  const points=data.points.filter(visible);
  const ordered=[...groups.values()].sort((a,b)=>reportOrder(identity(a),identity(b))).map(history=>{
    const rows=history.filter(visible);
    const windows=rows.length?windowsFor(history).map(w=>({...w,points:w.points.filter(visible)})).filter(w=>w.points.length):[];
    return {rows,windows};
  }).filter(group=>group.rows.length);
  updateChart("quota-charts",JSON.stringify([from,to,data.points]),()=>{
    if(!ordered.length)return [make("p","No quota observations match this selection yet.","notice")];
    const axis=reportAxis(ordered.flatMap(group=>group.windows),points,from,to);
    return ordered.map(({rows,windows})=>{const latest=rows.at(-1);return quotaChart(rows,latest.accountName+" · "+latest.scopeLabel+" · "+latest.kind,windows,axis);});
  });
  $("windows").replaceChildren();let count=0;
  for(const {windows} of ordered){
    count+=windows.length;
    windows.forEach((window,index)=>{
      const latest=window.points.at(-1)!,tr=make("tr"),previous=windows[index-1];
      const delta=previous?window.start-previous.end:0;
      const transition=!previous?"First observed":previous.refill&&previous.refill.by<previous.end?"After early refill":
        Math.abs(delta)<1000?"Continuous":delta<0?"Early reset":"Delayed start";
      const headers=window.points.filter(point=>point.source==="response-header").length;
      const refill=window.refill;
      const interval=refill?(refill.by<window.end?"Early · ":"")+instant(refill.after)+" – "+instant(refill.by):"—";
      for(const value of [latest.accountName+" / "+latest.scopeLabel,latest.kind,instant(window.start),instant(window.end),
        latest.remainingPercent===null?"Unknown":latest.remainingPercent.toFixed(1)+"%",full(window.points.length),
        headers+" headers · "+(window.points.length-headers)+" API",transition,interval])tr.append(make("td",value));
      $("windows").append(tr);
    });
  }
  if(!count){const tr=make("tr"),td=make("td","No active windows observed.","no-results");td.colSpan=9;tr.append(td);$("windows").append(tr);}
  const latest=points.at(-1);cards("quota-cards",[["Accounts",full(new Set(points.map((point:any)=>point.authIndex)).size)],["Active windows",full(count)],["Quota observations",full(points.length)],["Last observation",latest?instant(latest.observedAt)+" "+zone():"—"]]);
}
