// Keep changed IDs only. A stale cursor or a different process gets a fresh snapshot.
export class Changes<T extends {id:number}> {
  private rows=new Map<number,T>();
  private journal=new Map<string,number[]>();
  private cursor:string=crypto.randomUUID();
  private version="";
  constructor(private load:()=>T[]){}

  read(version:string,since:string|null){
    if(version!==this.version){
      const next=new Map(this.load().map(row=>[row.id,row]));
      const changed:number[]=[];
      for(const [id,row] of next){
        if(JSON.stringify(row)!==JSON.stringify(this.rows.get(id)))changed.push(id);
      }
      for(const id of this.rows.keys())if(!next.has(id))changed.push(id);
      if(changed.length){
        this.journal.set(this.cursor,changed);
        if(this.journal.size>64)this.journal.delete(this.journal.keys().next().value!);
        this.cursor=crypto.randomUUID();
        this.rows=next;
      }
      this.version=version;
    }
    const cursor=this.cursor;
    if(since===cursor)return null;
    if(!since||!this.journal.has(since))return {cursor,reset:true,rows:[...this.rows.values()],deleted:[]};
    const ids=new Set<number>();
    let include=false;
    for(const [key,changes] of this.journal){
      if(key===since)include=true;
      if(include)for(const id of changes)ids.add(id);
    }
    const rows:T[]=[],deleted:number[]=[];
    for(const id of ids){
      const row=this.rows.get(id);
      if(row)rows.push(row);else deleted.push(id);
    }
    return {cursor,reset:false,rows,deleted};
  }
}
