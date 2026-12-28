import { logger } from "../logger";
import { fetchWithLogging } from "../http";
import { setTimeout as delay } from "node:timers/promises";
import type { Config } from "../config";
import { Store } from "../storage/store";
import { extractQuota, quotaAccounts, type QuotaResponse, type QuotaSnapshot } from "../models/quota";

import { failure } from "../models/failure";

class AuthenticationError extends Error {}
export type Job = { running:boolean; lastAttempt:string|null; lastSuccess:string|null; lastError:string|null; nextAttempt:string|null };
const job = ():Job => ({running:false,lastAttempt:null,lastSuccess:null,lastError:null,nextAttempt:null});
const now = () => new Date().toISOString();
const parseJson = (raw:string,context:string):any => {try{return JSON.parse(raw);}catch{throw new Error(`Invalid ${context} JSON`);}};
export class Collectors {
  readonly usage=job(); readonly quota=job();
  readonly accounts=new Map<string,Job & {name:string}>();
  private activeAccounts=new Set<string>();
  private controller=new AbortController();
  private usageTask:Promise<void>|null=null;
  private quotaTask:Promise<void>|null=null;
  private cron:ReturnType<typeof Bun.cron>|null=null;
  constructor(readonly config:Config,readonly store:Store) {}
  private error(error:unknown) {
    let message=error instanceof Error?error.message:String(error);
    if(this.config.password){
      // URL serializers escape different subsets of characters; match each byte encoding too.
      const pattern=Array.from(this.config.password,char=>{
        const literal=char.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
        const encoded=Array.from(new TextEncoder().encode(char),byte=>"%"+byte.toString(16).padStart(2,"0")).join("").replace(/[a-f]/g,hex=>`[${hex.toUpperCase()}${hex}]`);
        return `(?:${literal}|${encoded}${char===" "?"|\\+":""})`;
      }).join("");
      message=message.replace(new RegExp(pattern,"g"),"[redacted]");
    }
    return message;
  }
  private async wait(ms:number) { await delay(ms,undefined,{signal:this.controller.signal}); }
  private async request(url:string,init?:RequestInit) {
    if(!this.config.password)throw new Error("Set MANAGEMENT_PASSWORD in .env to enable collection");
    try {
      return await fetchWithLogging(url,{...init,headers:{Authorization:`Bearer ${this.config.password}`,"Content-Type":"application/json"},redirect:"error",signal:AbortSignal.any([this.controller.signal,AbortSignal.timeout(this.config.requestTimeoutMs)])},value=>this.error(value));
    }catch(error){throw new Error(`${url}: ${error instanceof Error?error.message:String(error)}`);}
  }
  private async text(response:Response) {
    try{return await response.text();}
    catch(error){throw new Error(`${response.url}: ${error instanceof Error?error.message:String(error)}`);}
  }
  private async retry<T>(operation:()=>Promise<T>) {
    for(let attempt=0;;attempt++) {
      try{return await operation();}
      catch(error){if(this.controller.signal.aborted||error instanceof AuthenticationError||attempt===2)throw error;await this.wait(this.config.retryDelayMs);}
    }
  }
  start() {
    this.cron=Bun.cron(this.config.quotaCron,async()=>{await this.runQuota();},{tz:"UTC"});
    this.usageTask=this.runUsage();
    void this.runQuota();
  }
  private async runUsage() {
    while(!this.controller.signal.aborted) {
      this.usage.running=true;this.usage.lastAttempt=now();this.usage.nextAttempt=null;
      try {
        const response=await this.request(this.config.usageUrl);
        if(!response.ok){await response.body?.cancel();throw new Error(`Usage HTTP ${response.status}: ${this.config.usageUrl}`);}
        const raw=await this.text(response);
        let parsed:unknown;try{parsed=JSON.parse(raw);}catch{}
        if(!Array.isArray(parsed)||parsed.length)await this.store.save("usage",raw);
        if(!Array.isArray(parsed))throw new Error("Usage endpoint did not return a JSON array; raw response saved");
        this.usage.lastSuccess=now();this.usage.lastError=null;
        if(parsed.length)continue;
      }catch(error){if(this.controller.signal.aborted)break;this.usage.lastError=this.error(error);logger.warn("[usage]",this.usage.lastError);}
      finally{this.usage.running=false;}
      this.usage.nextAttempt=new Date(Date.now()+this.config.usageIntervalMs).toISOString();
      try{await this.wait(this.config.usageIntervalMs);}catch{break;}
    }
    this.usage.running=false;this.usage.nextAttempt=null;
  }
  runQuota():Promise<void> {
    if(this.quotaTask)return this.quotaTask;
    if(this.controller.signal.aborted)return Promise.resolve();
    this.quotaTask=this.pollQuota().catch(error=>{
      if(!this.controller.signal.aborted){this.quota.lastError=this.error(error);logger.warn("[quota]",this.quota.lastError);}
    }).finally(()=>{
      this.quota.running=false;
      this.quota.nextAttempt=this.controller.signal.aborted?null:Bun.cron.parse(this.config.quotaCron,Date.now(),{tz:"UTC"})?.toISOString()??null;
      this.quotaTask=null;
    });
    return this.quotaTask;
  }
  private async pollQuota() {
    this.quota.running=true;this.quota.lastAttempt=now();this.quota.nextAttempt=null;
    const accounts=await this.retry(async()=>{
      const response=await this.request(`${this.config.managementUrl}/credentials`);
      if(!response.ok){await response.body?.cancel();throw new Error(`Credentials HTTP ${response.status}: ${this.config.managementUrl}/credentials`);}
      return quotaAccounts(parseJson(await this.text(response),"credentials response").files);
    });
    this.activeAccounts=new Set(accounts.map(account=>account.authIndex));
    const errors:string[]=[];
    for(const account of accounts) {
      if(this.controller.signal.aborted)break;
      const state=this.accounts.get(account.authIndex)??{...job(),name:account.name};
      state.name=account.name;state.running=true;state.lastAttempt=now();this.accounts.set(account.authIndex,state);
      const header:Record<string,string>={Authorization:"Bearer $TOKEN$","Content-Type":"application/json","User-Agent":"codex-tui/0.149.1 (Mac OS 26.5.2; arm64) iTerm.app/3.6.11 (codex-tui; 0.149.1)"};
      if(account.accountId)header["Chatgpt-Account-Id"]=account.accountId;
      const call=async(url:string,extra:Record<string,string>={}):Promise<QuotaResponse>=>{
        let result:QuotaResponse={observedAt:now(),statusCode:null,raw:null,error:null};
        try {
          return await this.retry(async()=>{
            try {
            result={observedAt:now(),statusCode:null,raw:null,error:null};
            logger.debug(`[quota] account=${account.authIndex} GET ${url}`);
            const response=await this.request(`${this.config.managementUrl}/requests/api-call`,{method:"POST",body:JSON.stringify({authIndex:account.authIndex,method:"GET",url,header:{...header,...extra}})});
            result.statusCode=response.status;result.raw=await this.text(response);
            if(!response.ok)throw new Error(`Management HTTP ${response.status}: ${this.config.managementUrl}/requests/api-call`);
            const envelope=parseJson(result.raw,"API-call envelope");
            const status=Number(envelope.status_code);
            logger.debug(`[quota] account=${account.authIndex} GET ${url} ${status}`);
            if(status===401||status===403){
              const code=failure(status,envelope.body)?.errorCode;
              throw new AuthenticationError(`Upstream HTTP ${status}${code?" ("+code+")":""}: ${url.split("?")[0]}${url.includes("?account_id=")?"?account_id=[redacted]":""}`);
            }
            if(!Number.isFinite(status)||status<200||status>=300)throw new Error(`Upstream HTTP ${status}: ${url.replace(/([?&]account_id=)[^&]*/g,"$1[redacted]")}`);
            const body=typeof envelope.body==="string"?parseJson(envelope.body,"upstream body"):envelope.body;
            if(!body||typeof body!=="object"||Array.isArray(body))throw new Error("Invalid upstream JSON body");
            return result;
            }catch(error){logger.debug(`[quota] account=${account.authIndex} GET ${url} failed: ${this.error(error)}`);throw error;}
          });
        }catch(error){return {...result,error:this.error(error)};}
      };
      try {
        const [usage,subscription,resetCredits]=await Promise.all([
          call("https://chatgpt.com/backend-api/wham/usage"),
          account.accountId?call(`https://chatgpt.com/backend-api/subscriptions?account_id=${encodeURIComponent(account.accountId)}`):Promise.resolve({observedAt:now(),statusCode:null,raw:null,error:null}),
          call("https://chatgpt.com/backend-api/wham/rate-limit-reset-credits",{Accept:"application/json","OpenAI-Beta":"codex-1",Originator:"Codex Desktop"}),
        ]);
        const snapshot:QuotaSnapshot={version:1,observedAt:usage.observedAt,intervalMs:this.config.quotaIntervalMs,account,responses:{usage,subscription,resetCredits}};
        if(this.controller.signal.aborted)break;
        await this.store.save("quota",JSON.stringify(snapshot,null,2)+"\n");
        if(!usage.error&&extractQuota(snapshot).length){state.lastSuccess=now();this.quota.lastSuccess=state.lastSuccess;}
        const failures=Object.entries(snapshot.responses).filter(([,response])=>response.error).map(([kind,response])=>`${kind}: ${response.error}`);
        if(!usage.error&&!extractQuota(snapshot).length)failures.push("No active quota windows reported");
        state.lastError=failures.length?failures.join("; "):null;
      }catch(error){state.lastError=this.error(error);}
      finally{state.running=false;}
      if(state.lastError)errors.push(`${account.authIndex}: ${state.lastError}`);
    }
    this.quota.lastError=errors.length?errors.join("\n"):null;
  }
  status() {
    const collectionEnabled=this.cron!==null;
    const observed=this.store.latestQuotaObservations(),latest=[...observed.values()].sort().at(-1)??null;
    const describe=(state:Job,interval:number,lastObservedAt?:string|null)=>{
      const reference=lastObservedAt===undefined?state.lastSuccess:lastObservedAt;
      return {...state,enabled:collectionEnabled,...(lastObservedAt===undefined?{}:{lastObservedAt}),stale:!reference||Date.now()-Date.parse(reference)>interval*1.5};
    };
    return {collectionEnabled,usage:describe(this.usage,this.config.usageIntervalMs),quota:describe(this.quota,this.config.quotaIntervalMs,latest),accounts:[...this.accounts].map(([authIndex,state])=>({authIndex,...describe(state,this.config.quotaIntervalMs,observed.get(authIndex)??null),nextAttempt:this.activeAccounts.has(authIndex)?this.quota.nextAttempt:null,name:state.name}))};
  }
  async stop() {
    this.controller.abort();this.cron?.stop();this.cron=null;
    await Promise.allSettled([this.usageTask,this.quotaTask].filter(Boolean));
  }
}
