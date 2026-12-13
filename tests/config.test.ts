import {expect,test} from "bun:test";
import {loadConfig} from "../src/config";

test("collection defaults enabled and supports positive/negative environment controls",()=>{
  expect(loadConfig({}).port).toBe(41053);
  expect(loadConfig({PORT:"3020"}).port).toBe(3020);
  expect(loadConfig({}).collect).toBe(true);
  for(const value of ["true","1"," TRUE "]) {
    expect(loadConfig({COLLECT:value}).collect).toBe(true);
    expect(loadConfig({NO_COLLECT:value}).collect).toBe(false);
  }
  for(const value of ["false","0"," FALSE "]) {
    expect(loadConfig({COLLECT:value}).collect).toBe(false);
    expect(loadConfig({NO_COLLECT:value}).collect).toBe(true);
  }
  expect(loadConfig({COLLECT:"true",NO_COLLECT:"true"}).collect).toBe(false);
  expect(loadConfig({COLLECT:"false",NO_COLLECT:"false"}).collect).toBe(true);
});
test("CLI controls override environment, support both polarities and use the last flag",()=>{
  expect(loadConfig({COLLECT:"true"},".",["--no-collect"]).collect).toBe(false);
  expect(loadConfig({NO_COLLECT:"true"},".",["--collect"]).collect).toBe(true);
  expect(loadConfig({},".",["--collect","--no-collect"]).collect).toBe(false);
  expect(loadConfig({},".",["--no-collect","--collect"]).collect).toBe(true);
  expect(loadConfig({},".",["--collect=false"]).collect).toBe(false);
  expect(loadConfig({},".",["--no-collect=false"]).collect).toBe(true);
  expect(loadConfig({COLLECT:"invalid",NO_COLLECT:"invalid"},".",["--no-collect"]).collect).toBe(false);
  expect(()=>loadConfig({COLLECT:"invalid"})).toThrow("COLLECT must be");
  expect(()=>loadConfig({},".",["--collect=invalid"])).toThrow("--collect must be");
  expect(()=>loadConfig({},".",["--unknown"])).toThrow("Unknown argument");
});

test("pricing downloads are independent of usage collection and can be disabled for offline reports",()=>{
  expect(loadConfig({COLLECT:"false"}).pricing).toBe(true);
  expect(loadConfig({PRICING:"false"}).pricing).toBe(false);
  expect(()=>loadConfig({PRICING:"invalid"})).toThrow("PRICING must be");
});
