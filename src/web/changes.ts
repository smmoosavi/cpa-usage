export function changeReader(path:string,field:"observedAt"|"timestamp"){
  let cursor="",rows=new Map<number,any>(),ordered:any[]=[];
  return async (signal:AbortSignal)=>{
    const response=await fetch(path+"?changes=1"+(cursor?"&since="+encodeURIComponent(cursor):""),{signal,cache:"no-store"});
    if(response.status===204&&cursor)return ordered;
    if(!response.ok)throw new Error("Could not refresh history");
    const update=await response.json();
    if(signal.aborted||!update.cursor||(!cursor&&!update.reset))throw new Error("Invalid history update");
    const next=update.reset?new Map<number,any>():new Map(rows);
    for(const id of update.deleted)next.delete(id);
    for(const row of update.rows)next.set(row.id,row);
    const direction=field==="timestamp"?-1:1;
    ordered=[...next.values()].sort((a,b)=>direction*(a[field]<b[field]?-1:a[field]>b[field]?1:a.id-b.id));
    rows=next;
    cursor=update.cursor;
    return ordered;
  };
}
