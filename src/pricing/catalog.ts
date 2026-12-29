import { mkdir, readdir, rename, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Usage } from "../models/usage";
import { fetchWithLogging } from "../http";

const repository="https://api.github.com/repos/BerriAI/litellm/commits?path=model_prices_and_context_window.json&per_page=1";
const rawUrl=(sha:string)=>`https://raw.githubusercontent.com/BerriAI/litellm/${sha}/model_prices_and_context_window.json`;
const day=86400000;
type Entry={provider:string;rates:Record<string,number>};
export type Snapshot={version:1;observedAt:string;sourceUrl:string;commit:string;hash:string;models:Record<string,Entry>};
export type CostParts={input:number;output:number;cache:number};
export type Cost={parts?:CostParts;usd:number|null;snapshot:string|null;basis:"observed"|"earliest"|null;reason:string|null};
const object=(value:unknown):value is Record<string,any>=>!!value&&typeof value==="object"&&!Array.isArray(value);
const validRate=(value:unknown):value is number=>typeof value==="number"&&Number.isFinite(value)&&value>=0;
const hash=(value:string)=>new Bun.CryptoHasher("sha256").update(value).digest("hex");

export function normalize(raw:unknown):Record<string,Entry>{
  if(!object(raw))throw new Error("Invalid catalog");
  const models:Record<string,Entry>=Object.create(null);
  for(const [model,value] of Object.entries(raw)){
    if(!object(value)||typeof value.litellm_provider!=="string"||!["chat","completion","responses"].includes(value.mode))continue;
    if(!validRate(value.input_cost_per_token)||!validRate(value.output_cost_per_token))continue;
    const rates:Record<string,number>={};
    for(const [key,rate] of Object.entries(value))if(/^(input_cost_per_token|output_cost_per_token|cache_read_input_token_cost|cache_creation_input_token_cost)(_|$)/.test(key)&&validRate(rate))rates[key]=rate;
    models[model]={provider:value.litellm_provider,rates};
  }
  if(!Object.keys(models).length)throw new Error("No token prices in catalog");
  return models;
}
function validSnapshot(value:unknown):value is Snapshot{
  return object(value)&&value.version===1&&typeof value.observedAt==="string"&&Number.isFinite(Date.parse(value.observedAt))&&typeof value.commit==="string"&&/^[a-f0-9]{40}$/.test(value.commit)&&typeof value.hash==="string"&&/^[a-f0-9]{64}$/.test(value.hash)&&value.sourceUrl===rawUrl(value.commit)&&object(value.models)&&Object.keys(value.models).length>0&&Object.values(value.models).every(entry=>object(entry)&&typeof entry.provider==="string"&&object(entry.rates)&&validRate(entry.rates.input_cost_per_token)&&validRate(entry.rates.output_cost_per_token)&&Object.values(entry.rates).every(validRate));
}

export class Pricing {
  snapshots:Snapshot[]=[];
  private task:Promise<void>|null=null;
  private controller=new AbortController();
  private nextAttempt=0;
  lastCheckedAt:string|null=null;
  constructor(readonly directory:string,private request:(url:string,init?:RequestInit)=>Promise<Response>=fetchWithLogging,readonly enabled=true){}
  async load(){
    try{
      const snapshots:Snapshot[]=[];
      for(const file of (await readdir(this.directory)).filter(file=>file.endsWith(".json")).sort()){
        try{const value=JSON.parse(await readFile(join(this.directory,file),"utf8"));if(validSnapshot(value)&&hash(JSON.stringify(value.models))===value.hash)snapshots.push(value);}catch{/* Incomplete snapshots never affect usage reports. */}
      }
      this.snapshots=snapshots.sort((a,b)=>a.observedAt.localeCompare(b.observedAt));
      this.lastCheckedAt=this.snapshots.at(-1)?.observedAt??null;
    }catch{/* No snapshot yet is a normal unavailable state. */}
  }
  status(){const latest=this.snapshots.at(-1);return {available:!!latest,enabled:this.enabled,refreshing:!!this.task,lastCheckedAt:this.lastCheckedAt,observedAt:latest?.observedAt??null,commit:latest?.commit??null,sourceUrl:latest?.sourceUrl??null,snapshots:this.snapshots.length,stale:!!latest&&Date.now()-Date.parse(latest.observedAt)>2*day};}
  refresh(){
    if(this.task)return this.task;
    if(!this.enabled||this.controller.signal.aborted||Date.now()<this.nextAttempt)return Promise.resolve();
    this.task=this.download().catch(()=>{this.nextAttempt=Date.now()+3600000;}).finally(()=>{this.task=null;});
    return this.task;
  }
  private async download(){
    const signal=AbortSignal.any([this.controller.signal,AbortSignal.timeout(30000)]);
    const response=await this.request(repository,{signal,headers:{Accept:"application/vnd.github+json"}});
    if(!response.ok)throw new Error("Pricing source unavailable");
    const commits=await response.json();const commit=commits?.[0]?.sha;
    if(typeof commit!=="string"||!/^[a-f0-9]{40}$/.test(commit))throw new Error("Invalid pricing revision");
    const responseData=await this.request(rawUrl(commit),{signal});
    if(!responseData.ok)throw new Error("Pricing download unavailable");
    const raw=await responseData.text(),models=normalize(JSON.parse(raw));
    const observedAt=new Date().toISOString(),contentHash=hash(JSON.stringify(models));
    // Record daily observations even if rates are unchanged: gaps must not imply historical effective dates.
    const snapshot:Snapshot={version:1,observedAt,sourceUrl:rawUrl(commit),commit,hash:contentHash,models};
    await mkdir(this.directory,{recursive:true});
    const path=join(this.directory,`${observedAt.replace(/[:.]/g,"-")}-${contentHash.slice(0,12)}.json`);
    await Bun.write(path+".tmp",JSON.stringify(snapshot));await rename(path+".tmp",path);
    this.snapshots.push(snapshot);this.lastCheckedAt=observedAt;this.nextAttempt=Date.now()+day;
  }
  async close(){this.controller.abort();await this.task;}
  estimate(usage:Usage,includeParts=false):Cost{
    const unavailable=(reason:string,snapshot:Snapshot|undefined=undefined,basis:Cost["basis"]=null):Cost=>({usd:null,snapshot:snapshot?.hash??null,basis,reason});
    if(!this.snapshots.length)return unavailable("Cost unavailable");
    const time=usage.timestamp?Date.parse(usage.timestamp):NaN;
    const snapshot=[...this.snapshots].reverse().find(item=>Date.parse(item.observedAt)<=time)??this.snapshots[0];
    const basis=Number.isFinite(time)&&time>=Date.parse(snapshot.observedAt)?"observed":"earliest";
    const provider=({codex:"openai",claude:"anthropic",gemini:"gemini"} as Record<string,string>)[usage.provider]??usage.provider;
    const entry=[snapshot.models[`${provider}/${usage.model}`],snapshot.models[usage.model]].find(entry=>entry?.provider===provider);
    if(!entry)return unavailable("Unpriced model",snapshot,basis);
    if(usage.tokenCountsKnown===false)return unavailable("Missing token counts",snapshot,basis);
    if(usage.unclassified>0||usage.input+usage.output!==usage.total||usage.cached+usage.cacheWrite>usage.input||usage.uncached+usage.cached+usage.cacheWrite!==usage.input)return unavailable("Incomplete token breakdown",snapshot,basis);
    const tier=usage.serviceTier??"default";
    const suffix=({default:"",standard:"",auto:"",priority:"_priority",flex:"_flex",batch:"_batches",ultrafast:"_ultrafast"} as Record<string,string>)[tier];
    if(suffix===undefined)return unavailable("Unpriced service tier",snapshot,basis);
    const thresholds=Object.keys(entry.rates).flatMap(key=>{const match=/^input_cost_per_token_above_(\d+)k_tokens$/.exec(key);return match&&usage.input>Number(match[1])*1000?[Number(match[1])]:[];});
    const context=thresholds.length?`_above_${Math.max(...thresholds)}k_tokens`:"";
    const rate=(key:string)=>{
      // LiteLLM uses both suffix orders for tier + context fields.
      const candidates=[key+context+suffix,key+suffix+context];
      if(!context)candidates.push(key+suffix);
      if(!suffix)candidates.push(key+context);
      for(const candidate of candidates)if(Object.hasOwn(entry.rates,candidate))return entry.rates[candidate];
      // Missing long-context rates inherit standard rates only when no override exists for this category.
      if(context&&!Object.keys(entry.rates).some(field=>field.startsWith(key+"_above_")))return entry.rates[key+suffix];
      return undefined;
    };
    const write12h=Math.min(usage.cacheWrite12h??0,usage.cacheWrite),write1h=Math.min(usage.cacheWrite1h??0,usage.cacheWrite-write12h);
    const parts:[number,string][]=[[usage.uncached,"input_cost_per_token"],[usage.cached,"cache_read_input_token_cost"],[usage.cacheWrite-write1h-write12h,"cache_creation_input_token_cost"],[write1h,"cache_creation_input_token_cost_above_1hr"],[write12h,"cache_creation_input_token_cost_above_12hr"],[usage.output,"output_cost_per_token"]];
    let usd=0;
    const breakdown=includeParts?{input:0,output:0,cache:0}:undefined;
    for(const [tokens,key] of parts){
      if(!tokens)continue;
      const price=rate(key);
      if(price===undefined)return unavailable("Missing token rate",snapshot,basis);
      const charge=tokens*price;
      usd+=charge;
      if(breakdown)breakdown[key.startsWith("cache_")?"cache":key==="output_cost_per_token"?"output":"input"]+=charge;
    }
    return Number.isFinite(usd)?{usd,parts:breakdown,snapshot:snapshot.hash,basis,reason:null}:unavailable("Invalid cost",snapshot,basis);
  }
}
