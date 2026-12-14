import type {QuotaPoint} from "../models/quota";

type QuotaWindow = {
  start:number; end:number; effectiveEnd:number; duration:number;
  points:QuotaPoint[]; explicitEnds:Set<number>;
  refill?:{after:number; by:number};
};

export const headerDriftMs=10000;

// A full allowance can report "now + duration" on every poll until the first request.
// A fixed boundary, even at 100%, is evidence of a running window.
function provisional(point:QuotaPoint){
  return (point.usedPercent===0||point.usedPercent===null) && Math.abs(Date.parse(point.startAt)-Date.parse(point.observedAt))<=headerDriftMs;
}

export function windowsFor(points:QuotaPoint[]){
  const groups:QuotaWindow[]=[];
  const exact=new Map<string,QuotaWindow>();
  const priority=(p:QuotaPoint)=>p.resetEstimated?2:p.source==="response-header"?1:0;
  // Anchor on explicit API times. Header timestamps can drift several seconds
  // around one boundary, but must never pull distinct API windows together.
  for(const point of [...points].sort((a,b)=>priority(a)-priority(b)||Date.parse(a.observedAt)-Date.parse(b.observedAt))){
    const end=Date.parse(point.endAt);
    const key=point.durationSeconds+"|"+end;
    const tolerance=priority(point)===1?headerDriftMs:2000;
    let group=exact.get(key), nearest=Infinity;
    if(!group)for(const candidate of groups){
      if(candidate.duration!==point.durationSeconds)continue;
      let distance=Math.abs(candidate.end-end);
      if(point.resetEstimated)for(const anchor of candidate.explicitEnds)distance=Math.min(distance,Math.abs(anchor-end));
      if(distance<=tolerance&&distance<nearest){group=candidate;nearest=distance;}
      if(distance===0)break;
    }
    if(!group){
      group={start:Date.parse(point.startAt),end,effectiveEnd:end,duration:point.durationSeconds,
        points:[],explicitEnds:new Set()};
      groups.push(group);
      exact.set(key,group);
    }
    if(!point.resetEstimated)group.explicitEnds.add(end);
    group.points.push(point);
  }

  const active:QuotaWindow[]=[];
  for(const group of groups.sort((a,b)=>a.start-b.start)){
    group.points.sort((a,b)=>Date.parse(a.observedAt)-Date.parse(b.observedAt));
    const first=group.points.find(p=>p.usedPercent!==null)??group.points[0],previous=active.at(-1);
    const idle=group.points.every(provisional);
    if(previous){
      // A refill can precede the next active window by hours. Keep the first
      // full reading as an upper bound, even if no more requests ever arrive.
      if(!previous.refill){
        // The first full poll may still carry the old reset time.
        const boundary=Date.parse(first.observedAt);
        const last=previous.points.findLast(p=>p.usedPercent!==null&&p.usedPercent>0&&Date.parse(p.observedAt)<boundary);
        if(last){
          const after=Date.parse(last.observedAt);
          const full=previous.points.find(p=>p.usedPercent===0&&Date.parse(p.observedAt)>after&&Date.parse(p.observedAt)<=boundary);
          if(full||first.usedPercent===0){
            const by=full?Date.parse(full.observedAt):boundary;
            previous.refill={after,by};
            previous.effectiveEnd=Math.min(previous.end,by);
          }
        }
      }
      if(!idle)previous.effectiveEnd=Math.min(previous.effectiveEnd,group.start);
    }
    if(!idle)active.push(group);
  }
  return active;
}
