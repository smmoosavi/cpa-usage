import type {Reports} from "../api/reports";

type Update=NonNullable<ReturnType<Reports["read"]>>;
function apply(previous:any,patch:NonNullable<Update["patch"]>){
  const next={...previous,...patch.values};
  for(const key of Object.keys(patch.groups)){
    const {changed,removed}=patch.groups[key];
    const group={...previous[key],...changed};
    for(const name of removed)delete group[name];
    next[key]=group;
  }
  for(const key of Object.keys(patch.lists)){
    const items=[];
    for(const item of patch.lists[key]){
      if(Array.isArray(item)){
        const [start,count]=item;
        for(let i=start;i<start+count;i++)items.push(previous[key][i]);
      }else items.push(item);
    }
    next[key]=items;
  }
  return next;
}

// One independent baseline per report, including across rolling date ranges.
export function reportReader(){
  let cursor="",data:any;
  return async (path:string,signal:AbortSignal)=>{
    const query=path+(path.includes("?")?"&":"?")+"changes=1"+(cursor?"&since="+cursor:"");
    const response=await fetch(query,{signal,cache:"no-store"});
    if(response.status===204&&cursor)return data;
    if(!response.ok)throw new Error((await response.json()).error??"Could not refresh report");
    const update=await response.json();
    if(signal.aborted)throw new Error("Report refresh cancelled");
    // Older servers ignore the changes parameter and return the regular report.
    if(!update.cursor)return update;
    data=update.patch?apply(data,update.patch):update.data;
    cursor=update.cursor;
    return data;
  };
}
