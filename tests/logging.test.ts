import { expect, spyOn, test } from "bun:test";
import { createLogger, logger } from "../src/logger";
import { fetchWithLogging } from "../src/http";
import { createHandler } from "../src/api/handler";
import type { Store } from "../src/storage/store";
import { Collectors } from "../src/collectors/jobs";
import { loadConfig } from "../src/config";

test("log levels default to info and validate configuration",()=>{
  expect(loadConfig({}).logLevel).toBe("info");
  for(const logLevel of ["debug","info","warn","error"])expect(loadConfig({LOG_LEVEL:logLevel}).logLevel).toBe(logLevel);
  expect(()=>loadConfig({LOG_LEVEL:"invalid"})).toThrow("LOG_LEVEL must be");
  const output=spyOn(process.stdout,"write").mockImplementation(()=>true);
  try {
    const log=createLogger();log.debug("hidden");expect(output).not.toHaveBeenCalled();
    log.setLevel("debug");log.debug("visible");expect(output).toHaveBeenCalledWith("visible\n");
  }finally{output.mockRestore();}
});

test("incoming requests log success and error status without query values",()=>{
  const debug=spyOn(logger,"debug").mockImplementation(()=>{});
  const error=spyOn(logger,"error").mockImplementation(()=>{});
  const handle=createHandler({} as Store,{} as Collectors,{"/":{body:"ok",contentType:"text/plain"}});
  try {
    for(const [path,method,status] of [["/","GET",200],["/missing?token=SECRET","GET",404],["/","POST",405],["/api/usage/summary?from=bad","GET",400],["/api/usage/summary","GET",500]] as const){
      expect(handle(new Request(`http://localhost${path}`,{method})).status).toBe(status);
      expect(debug.mock.calls.at(-1)?.[0]).toMatch(new RegExp(`^\\[http\\] ${method} ${path.split("?")[0]} ${status} \\d+\\.\\dms$`));
    }
    expect(JSON.stringify(debug.mock.calls)).not.toContain("SECRET");
  }finally{debug.mockRestore();error.mockRestore();}
});

test("outgoing requests log status, duration and failures while excluding secrets",async()=>{
  const debug=spyOn(logger,"debug").mockImplementation(()=>{});
  const endpoint=Bun.serve({hostname:"127.0.0.1",port:0,fetch:()=>new Response("ok",{status:503})});
  const url=new URL("/SECRET?token=QUERY_SECRET",endpoint.url).href;
  try {
    const response=await fetchWithLogging(url,{method:"POST",headers:{Authorization:"Bearer HEADER_SECRET"},body:"BODY_SECRET"},value=>value.replace("SECRET","[redacted]"));
    expect(response.status).toBe(503);expect(await response.text()).toBe("ok");
    expect(debug.mock.calls.at(-1)?.[0]).toMatch(/503 \d+\.\dms$/);
    await endpoint.stop(true);
    await expect(fetchWithLogging(url,undefined,value=>value.replace("SECRET","[redacted]"))).rejects.toThrow();
    expect(debug.mock.calls.at(-1)?.[0]).toMatch(/failed \d+\.\dms$/);
    expect(JSON.stringify(debug.mock.calls)).not.toContain("SECRET");
    expect(JSON.stringify(debug.mock.calls)).toContain("[redacted]");
  }finally{await endpoint.stop(true);debug.mockRestore();}
});

test("each failed quota attempt identifies its account and upstream URL",async()=>{
  const debug=spyOn(logger,"debug").mockImplementation(()=>{});
  const endpoint=Bun.serve({hostname:"127.0.0.1",port:0,fetch(request){
    return new URL(request.url).pathname.endsWith("credentials")
      ?Response.json({files:[{provider:"codex",auth_index:"account-one"}]})
      :new Response("unavailable",{status:503});
  }});
  const collectors=new Collectors({...loadConfig({}),password:"test",managementUrl:endpoint.url.href.replace(/\/$/,""),retryDelayMs:1},{save:async()=>{}} as unknown as Store);
  try {
    await collectors.runQuota();
    const failures=debug.mock.calls.map(call=>String(call[0])).filter(message=>message.startsWith("[quota]")&&message.includes("failed:"));
    for(const path of ["wham/usage","wham/rate-limit-reset-credits"]){
      const attempts=failures.filter(message=>message.includes(`account=account-one GET https://chatgpt.com/backend-api/${path} failed: Management HTTP 503`));
      expect(attempts).toHaveLength(3);
    }
  }finally{await collectors.stop();await endpoint.stop(true);debug.mockRestore();}
});
