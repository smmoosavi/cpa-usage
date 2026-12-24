// Ordered lists may slide (pagination), grow at either end, or contain duplicates.
// Copy runs of identical rows from the exact previous response, preserving order.
function listDelta(before:unknown[],after:unknown[]){
  const positions=new Map(before.map((row,index)=>[JSON.stringify(row),index]));
  const result:unknown[]=[];
  let run:[number,number]|undefined;
  for(const row of after){
    const index=positions.get(JSON.stringify(row));
    if(index===undefined){result.push(row);run=undefined;}
    else if(run&&index===run[0]+run[1])run[1]++;
    else{run=[index,1];result.push(run);}
  }
  return result;
}

type Report=Record<string,any>;
function difference(before:Report,after:Report){
  const values:Report={},groups:Report={},lists:Report={};
  for(const [key,value] of Object.entries(after)){
    const old=before[key];
    if(JSON.stringify(old)===JSON.stringify(value))continue;
    if(key==="events"||key==="rows")lists[key]=listDelta(old,value);
    else if(["byHour","byDay","byModel","byProvider","bounds"].includes(key)){
      const changed=Object.entries(value).filter(([name,item])=>JSON.stringify(old[name])!==JSON.stringify(item));
      const removed=Object.keys(old).filter(name=>!Object.hasOwn(value,name));
      groups[key]={changed:Object.fromEntries(changed),removed};
    }else values[key]=value;
  }
  return {values,groups,lists};
}

// Reports are filter-dependent. Bound retained baselines across all clients and
// queries by both size and count. Eviction or restart simply sends a snapshot.
export class Reports {
  private cache=new Map<string,string>();
  private size=0;
  read(path:string,data:Report,since:string|null){
    const body=JSON.stringify(data);
    const cursor=new Bun.CryptoHasher("sha256").update(body).digest("hex");
    const key=path+cursor,previous=since&&this.cache.get(path+since);
    if(this.cache.delete(key))this.size-=body.length;
    this.cache.set(key,body);
    this.size+=body.length;
    while(this.cache.size>48||this.size>8_000_000){
      const oldest=this.cache.keys().next().value!;
      this.size-=this.cache.get(oldest)!.length;
      this.cache.delete(oldest);
    }
    if(since===cursor)return null;
    if(previous){
      const patch=difference(JSON.parse(previous),data);
      if(JSON.stringify(patch).length<body.length)return {cursor,patch};
    }
    return {cursor,data};
  }
}
