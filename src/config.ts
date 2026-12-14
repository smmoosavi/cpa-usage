import { resolve } from "node:path";
import type { LogLevel } from "./logger";
export type Config = ReturnType<typeof loadConfig>;
const boolean = (value:string,name:string) => {
    const normalized=value.trim().toLowerCase();
    if(normalized==="true"||normalized==="1")return true;
    if(normalized==="false"||normalized==="0")return false;
    throw new Error(`${name} must be true, false, 1, or 0`);
  };
export function collectionOverride(args:string[]) {
  let override:boolean|undefined;
  for(const arg of args){
    if(arg==="--collect")override=true;
    else if(arg==="--no-collect")override=false;
    else if(arg.startsWith("--collect="))override=boolean(arg.slice("--collect=".length),"--collect");
    else if(arg.startsWith("--no-collect="))override=!boolean(arg.slice("--no-collect=".length),"--no-collect");
    else throw new Error(`Unknown argument: ${arg}. Use --collect or --no-collect.`);
  }
  return override;
}
export function loadConfig(env: Record<string,string|undefined> = process.env, cwd = process.cwd(), args:string[] = []) {
  const logLevel=env.LOG_LEVEL??"info";
  if(!["debug","info","warn","error"].includes(logLevel))throw new Error("LOG_LEVEL must be debug, info, warn, or error");
  const collect=collectionOverride(args)??(env.NO_COLLECT!==undefined?!boolean(env.NO_COLLECT,"NO_COLLECT"):env.COLLECT!==undefined?boolean(env.COLLECT,"COLLECT"):true);
  const positive = (value: string | undefined, fallback: number, name: string) => {
    const parsed=Number(value ?? fallback);
    if (!Number.isSafeInteger(parsed)||parsed<=0) throw new Error(`${name} must be a positive integer`);
    return parsed;
  };
  const managementUrl = (env.CPA_MANAGEMENT_URL ?? new URL("/v8/management",env.CPA_USAGE_URL ?? "http://localhost:8317").href).replace(/\/$/,"");
  const port=positive(env.PORT,41053,"PORT"); if(port>65535)throw new Error("PORT must be at most 65535");
  return {
    cwd, collect, logLevel:logLevel as LogLevel, host:env.HOST ?? "127.0.0.1", port, password:env.MANAGEMENT_PASSWORD ?? "",
    dataDirectory:resolve(cwd,env.DATA_DIR ?? "data"), managementUrl,
    pricing:env.PRICING!==undefined?boolean(env.PRICING,"PRICING"):true,
    usageUrl:env.CPA_USAGE_URL ?? `${managementUrl}/observability/usage/queue`,
    usageIntervalMs:positive(env.CPA_USAGE_INTERVAL_MS,10000,"CPA_USAGE_INTERVAL_MS"),
    quotaCron:"*/10 * * * *", quotaIntervalMs:600000, requestTimeoutMs:30000, retryDelayMs:2000,
    legacy:{usage:[resolve(cwd,"usage"),...(env.CPA_USAGE_DIR?[resolve(cwd,env.CPA_USAGE_DIR)]:[])],quota:[resolve(cwd,"quota"),...(env.CPA_QUOTA_DIR?[resolve(cwd,env.CPA_QUOTA_DIR)]:[])]},
  };
}
