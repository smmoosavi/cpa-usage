import { resolve } from "node:path";
export type Config = ReturnType<typeof loadConfig>;
export function loadConfig(env: Record<string,string|undefined> = process.env, cwd = process.cwd()) {
  const positive = (value: string | undefined, fallback: number, name: string) => {
    const parsed=Number(value ?? fallback);
    if (!Number.isSafeInteger(parsed)||parsed<=0) throw new Error(`${name} must be a positive integer`);
    return parsed;
  };
  const managementUrl = (env.CPA_MANAGEMENT_URL ?? new URL("/v8/management",env.CPA_USAGE_URL ?? "http://localhost:8317").href).replace(/\/$/,"");
  const port=positive(env.PORT,3000,"PORT"); if(port>65535)throw new Error("PORT must be at most 65535");
  return {
    cwd, host:env.HOST ?? "127.0.0.1", port, password:env.MANAGEMENT_PASSWORD ?? "",
    dataDirectory:resolve(cwd,env.DATA_DIR ?? "data"), managementUrl,
    usageUrl:env.CPA_USAGE_URL ?? `${managementUrl}/observability/usage/queue`,
    usageIntervalMs:positive(env.CPA_USAGE_INTERVAL_MS,10000,"CPA_USAGE_INTERVAL_MS"),
    quotaCron:"*/10 * * * *", quotaIntervalMs:600000, requestTimeoutMs:30000, retryDelayMs:2000,
    legacy:{usage:[resolve(cwd,"usage"),...(env.CPA_USAGE_DIR?[resolve(cwd,env.CPA_USAGE_DIR)]:[])],quota:[resolve(cwd,"quota"),...(env.CPA_QUOTA_DIR?[resolve(cwd,env.CPA_QUOTA_DIR)]:[])]},
  };
}
