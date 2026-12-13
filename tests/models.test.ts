import {expect,test} from "bun:test";
import {extract,summarize} from "../src/models/usage";
import {extractQuota,quotaAccounts,type QuotaSnapshot} from "../src/models/quota";
import {canConnect,windowsFor} from "../src/web/quota-chart";
import {timeBuckets} from "../src/web/usage";

test("canonical and legacy token counts remain disjoint, with missing latency excluded",()=>{
  const row=extract({timestamp:"2026-12-12T00:00:00+08:00",tokens:{total_tokens:999},token_breakdown:{total_tokens:110,input:{total_tokens:100,uncached_tokens:15,cache_read_tokens:80,cache_write_tokens:5},output:{total_tokens:10,reasoning_tokens:4}},latency_ms:1000});
  expect(row).toMatchObject({timestamp:"2026-12-11T16:00:00.000Z",total:110,input:100,output:10,uncached:15,cached:80,cacheWrite:5,reasoning:4});
  const legacy=extract({tokens:{input_tokens:10,output_tokens:5,cached_tokens:7}});
  expect(legacy.uncached+legacy.cached+legacy.cacheWrite+legacy.output).toBe(legacy.total);
  expect(summarize([row,legacy])).toMatchObject({requests:2,total:125,averageLatencyMs:1000});
  expect(extract({timestamp:"invalid"}).timestamp).toBeNull();
  expect(summarize([]).averageLatencyMs).toBeNull();
});
test("Codex discovery excludes disabled accounts and resolves ID-token account metadata",()=>{
  expect(quotaAccounts([{auth_index:"one",provider:"codex",name:"Account",id_token:{chatgpt_account_id:"chatgpt-one",plan_type:"plus"}},{auth_index:"two",provider:"codex",disabled:true},{auth_index:"three",provider:"claude"}])).toEqual([{authIndex:"one",accountId:"chatgpt-one",name:"Account",planType:"plus"}]);
});
test("quota normalization classifies durations, handles relative resets, and keeps missing quota unknown",()=>{
  const observedAt="2026-12-11T12:00:00.000Z",window=(duration:number)=>({used_percent:"25",limit_window_seconds:duration,reset_at:Date.parse("2026-12-18T12:00:00Z")/1000});
  const payload={rate_limit:{primary_window:window(18000),secondary_window:window(604800)},additional_rate_limits:[{limit_name:"model-x",rate_limit:{primary_window:window(2592000)}}]};
  const sample:QuotaSnapshot={version:1,observedAt,intervalMs:600000,account:{authIndex:"one",accountId:null,name:"Account",planType:"plus"},responses:{usage:{observedAt,statusCode:200,error:null,raw:JSON.stringify({status_code:200,body:JSON.stringify(payload)})},subscription:{observedAt,statusCode:null,raw:null,error:null},resetCredits:{observedAt,statusCode:null,raw:null,error:null}}};
  const points=extractQuota(sample);expect(points.map(point=>point.kind)).toEqual(["5-hour","weekly","monthly"]);expect(points[1].startAt).toBe(observedAt);expect(points[2].scope).toBe("additional:model-x");expect(points[0].remainingPercent).toBe(75);
  sample.responses.usage.raw=JSON.stringify({status_code:200,body:{rate_limit:{primary_window:{limit_window_seconds:18000,reset_after_seconds:60}}}});
  expect(extractQuota(sample)[0]).toMatchObject({remainingPercent:null,endAt:"2026-12-11T12:01:00.000Z"});
  sample.responses.usage.raw=JSON.stringify({status_code:401});expect(extractQuota(sample)).toEqual([]);
});
test("quota chart breaks missed observations and delayed windows, preserving continuous and early resets",()=>{
  const first={observedAt:"2026-12-11T12:00:00Z",startAt:"2026-12-11T07:05:00Z",endAt:"2026-12-11T12:05:00Z",intervalMs:600000,remainingPercent:50,durationSeconds:18000};
  expect(canConnect(first,{...first,observedAt:"2026-12-11T12:13:00Z"})).toBe(true);
  expect(canConnect(first,{...first,observedAt:"2026-12-11T12:20:00Z"})).toBe(false);
  const next={...first,observedAt:"2026-12-11T12:10:00Z",startAt:"2026-12-11T12:06:00Z",endAt:"2026-12-11T17:06:00Z"};
  expect(canConnect(first,next)).toBe(false);expect(canConnect(first,{...next,startAt:first.endAt})).toBe(true);expect(canConnect(first,{...next,startAt:"2026-12-11T11:55:00Z"})).toBe(true);
  expect(windowsFor([first,next])).toHaveLength(2);
});
test("hourly chart buckets preserve dates, fill empty hours, and keep Unknown separate",()=>{
  const buckets=timeBuckets({"2026-12-11T23:00:00Z":{total:10},"2026-12-12T01:00:00Z":{total:20},Unknown:{total:3}},true);
  expect(buckets.map(([key])=>key)).toEqual(["2026-12-11T23:00:00Z","2026-12-12T00:00:00Z","2026-12-12T01:00:00Z","Unknown"]);
  expect(buckets[1][1].total).toBe(0);
});

test("header reset drift groups around API anchors without merging distinct API resets",()=>{
  const api={source:"quota-api",resetEstimated:false,startAt:"2026-12-01T00:00:00Z",endAt:"2026-12-08T00:00:00Z",observedAt:"2026-12-01T01:00:00Z",durationSeconds:604800};
  const header={...api,source:"response-header",startAt:"2026-12-01T00:00:03Z",endAt:"2026-12-08T00:00:03Z",observedAt:"2026-12-01T02:00:00Z"};
  const grouped=windowsFor([header,api]);
  expect(grouped).toHaveLength(1);expect(grouped[0].end).toBe(Date.parse(api.endAt));expect(grouped[0].points).toHaveLength(2);
  expect(windowsFor([api,{...api,endAt:"2026-12-08T00:00:01Z"},{...api,endAt:"2026-12-08T00:00:02Z"}])).toHaveLength(1);
  expect(windowsFor([api,{...header,source:"quota-api"}])).toHaveLength(2);
  expect(windowsFor([api,{...header,endAt:"2026-12-08T01:00:00Z"}])).toHaveLength(2);
  expect(windowsFor([header,{...header,endAt:"2026-12-08T00:00:05Z"}])).toHaveLength(1);
});
