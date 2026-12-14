import {expect,test} from "bun:test";
import {estimateWindows} from "../src/web/value";
import type {QuotaPoint} from "../src/models/quota";
const start=Date.parse("2026-12-01T00:00:00Z"),iso=(seconds:number)=>new Date(start+seconds*1000).toISOString();
const point=(time:number,used:number|null,account="one",reset=18000):QuotaPoint=>({source:"quota-api",resetEstimated:false,observedAt:iso(time),intervalMs:600000,authIndex:account,accountName:account,planType:"plus",scope:"main",scopeLabel:"Codex",kind:"5-hour",durationSeconds:18000,startAt:iso(reset-18000),endAt:iso(reset),usedPercent:used,remainingPercent:used===null?null:100-used});
const request=(time:number,usd:number|null,account="one")=>({authIndex:account,timestamp:iso(time),cost:{usd}});

test("value is independent per account and reset window, using weighted consumption",()=>{
  const points=[point(0,0),point(100,10),point(200,40),point(18000,0,"one",36000),point(18100,20,"one",36000),point(0,0,"two"),point(100,10,"two")];
  const rows=estimateWindows(points,[request(100,10),request(200,50),request(18100,40),request(100,30,"two")]);
  expect(rows.find(row=>row.account==="one"&&row.start===start)?.usd).toBe(150);
  expect(rows.find(row=>row.account==="one"&&row.start===start+18000000)?.usd).toBe(200);
  expect(rows.find(row=>row.account==="two")?.usd).toBe(300);
});

test("costs include rounded plateaus and exclude the first observation timestamp",()=>{
  const rows=estimateWindows([point(0,10),point(50,10),point(100,30),point(150,30)],[request(0,999),request(50,5),request(100,20),request(150,5),request(200,999)]);
  expect(rows[0]).toMatchObject({usd:150,cost:30,consumed:20,requests:3});
});

test("known free pricing estimates zero rather than treating it as missing pricing",()=>{
  expect(estimateWindows([point(0,0),point(100,20)],[request(100,0)])[0].usd).toBe(0);
});

test("sparse, flat, missing cost and unpriced windows remain unestimated",()=>{
  for(const [points,requests] of [
    [[point(0,10)],[request(0,10)]],
    [[point(0,10),point(100,10)],[request(50,10)]],
    [[point(0,10),point(100,30)],[]],
    [[point(0,10),point(100,30)],[request(50,null),request(100,30)]],
  ] as const){expect(estimateWindows([...points],[...requests])[0].usd).toBeNull();}
});

test("decreases and missing observations break segments without charging across the break",()=>{
  const rows=estimateWindows([point(0,0),point(100,10),point(150,null),point(200,0),point(300,10),point(400,0),point(500,10)],[request(100,10),request(175,999),request(300,20),request(400,999),request(500,30)]);
  expect(rows[0]).toMatchObject({usd:200,cost:60,consumed:30,requests:3});
});

test("weekly and 5-hour windows share usage while other scopes are excluded",()=>{
  const points=[point(0,0),point(100,20)];
  const weekly=points.map(p=>({...p,kind:"weekly",durationSeconds:604800,startAt:iso(0),endAt:iso(604800),usedPercent:p.usedPercent!/2}));
  const rows=estimateWindows([...points,...weekly,...points.map(p=>({...p,scope:"code-review"}))],[request(100,30)]);
  expect(rows).toHaveLength(2);expect(rows.find(row=>row.kind==="weekly")?.usd).toBe(300);expect(rows.find(row=>row.kind==="5-hour")?.usd).toBe(150);
});

test("early resets exclude old-window intervals crossing into the next window",()=>{
  for(const retainEarlierInterval of [false,true]){
    const points=[point(0,0),...(retainEarlierInterval?[point(50,10)]:[]),point(150,30),point(110,0,"one",18100),point(200,20,"one",18100)];
    const rows=estimateWindows(points,[request(50,10),request(125,40)]);
    const old=rows.find(row=>row.start===start)!,next=rows.find(row=>row.start===start+100000)!;
    expect(old).toMatchObject(retainEarlierInterval?{usd:100,cost:10,requests:1}:{usd:null,cost:0,requests:0});
    expect(next).toMatchObject({usd:200,cost:40,requests:1});
  }
});

test("rounding bounds use segment endpoints rather than every intermediate observation",()=>{
  const requests=[request(50,10),request(100,20)];
  for(const points of [[point(0,10),point(100,30)],[point(0,10),point(50,15),point(100,30)]]){
    const value=estimateWindows(points,requests)[0];
    expect(value.usd).toBe(150);
    expect(value.lowerUsd).toBeCloseTo(3000/21);
    expect(value.upperUsd).toBeCloseTo(3000/19);
  }
});

test("rounding bounds clip endpoint percentages to zero and one hundred",()=>{
  for(const [first,last] of [[0,20],[80,100]]){
    const value=estimateWindows([point(0,first),point(100,last)],[request(100,30)])[0];
    expect(value.lowerUsd).toBeCloseTo(3000/20.5);
    expect(value.upperUsd).toBeCloseTo(3000/19);
  }
});

test("rounding bounds accumulate uncertainty only across usable segments",()=>{
  const value=estimateWindows([point(0,10),point(100,20),point(200,null),point(300,30),point(400,40)],[request(100,10),request(250,999),request(400,20)])[0];
  expect(value.usd).toBe(150);
  expect(value.lowerUsd).toBeCloseTo(3000/22);
  expect(value.upperUsd).toBeCloseTo(3000/18);
});

test("tiny consumption has no finite upper bound; free and unestimated cases remain distinct",()=>{
  const points=[point(0,10),point(100,11)];
  expect(estimateWindows(points,[request(100,30)])[0]).toMatchObject({usd:3000,lowerUsd:1500,upperUsd:null});
  expect(estimateWindows(points,[request(100,0)])[0]).toMatchObject({usd:0,lowerUsd:0,upperUsd:0});
  expect(estimateWindows([point(0,10)],[])[0]).toMatchObject({usd:null,lowerUsd:null,upperUsd:null});
});

test("monthly windows estimate value and rounding bounds independently",()=>{
  const monthly=[point(0,10),point(100,30)].map(p=>({...p,kind:"monthly",durationSeconds:2592000,startAt:iso(0),endAt:iso(2592000)}));
  const value=estimateWindows(monthly,[request(100,30)])[0];
  expect(value.kind).toBe("monthly");expect(value.usd).toBe(150);
  expect(value.lowerUsd).toBeCloseTo(3000/21);expect(value.upperUsd).toBeCloseTo(3000/19);
});

test("header reset drift does not hide a partially consumed allowance before an early reset",()=>{
  const weekly=(time:number,used:number,reset:number,source:"quota-api"|"response-header"="quota-api")=>({...point(time,used,"one",reset),kind:"weekly",durationSeconds:604800,startAt:iso(reset-604800),source});
  const points=[weekly(100,10,604800),weekly(150,20,604801,"response-header"),weekly(175,25,604803,"response-header"),{...weekly(180,25,604804,"response-header"),resetEstimated:true},weekly(200,30,604800),weekly(300,0,605100),weekly(400,10,605100)];
  const rows=estimateWindows(points,[request(150,10),request(175,10),request(200,10),request(400,50)]);
  expect(rows).toHaveLength(2);
  const old=rows.find(row=>row.start===start)!;
  expect(old).toMatchObject({usd:150,cost:30,consumed:20,effectiveEnd:start+300000});
  expect(old.lowerUsd).toBeCloseTo(3000/21);expect(old.upperUsd).toBeCloseTo(3000/19);
  expect(rows.find(row=>row.start===start+300000)?.usd).toBe(500);
});

test("one-second API reset drift retains all consumption in one 5-hour allowance",()=>{
  const points=[point(100,10),point(150,20,"one",18001),point(200,40),point(400,0,"one",18300),point(500,20,"one",18300)];
  const rows=estimateWindows(points,[request(150,10),request(200,20),request(500,50)]);
  expect(rows).toHaveLength(2);
  expect(rows.find(row=>row.start===start)).toMatchObject({usd:100,cost:30,consumed:30,requests:2,effectiveEnd:start+300000});
  expect(rows.find(row=>row.start===start+300000)?.usd).toBe(250);
});

test("consumption between polls without requests does not dilute priced segments",()=>{
  const points=[point(0,0),point(100,10),point(700,40),point(800,50)];
  expect(estimateWindows(points,[request(100,10),request(800,20)])[0])
    .toMatchObject({usd:150,cost:30,consumed:20,requests:2});
});
