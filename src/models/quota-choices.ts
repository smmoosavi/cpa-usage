import type {QuotaPoint} from "./quota";

export function quotaChoices(points:QuotaPoint[]){
  const accounts=new Map(),scopes=new Map<string,string>(),kinds=new Set<string>();
  for(const point of points){
    accounts.set(point.authIndex,{authIndex:point.authIndex,name:point.accountName,planType:point.planType,lastObservedAt:point.observedAt});
    scopes.set(point.scope,point.scopeLabel);
    kinds.add(point.kind);
  }
  return {accounts:[...accounts.values()],scopes:[...scopes].map(([id,label])=>({id,label})),kinds:[...kinds]};
}
