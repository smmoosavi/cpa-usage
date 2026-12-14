import {expect,test} from "bun:test";
import type {QuotaPoint} from "../src/models/quota";
import {windowsFor} from "../src/web/quota-windows";
import {estimateWindows} from "../src/web/value";

const time=(seconds:number)=>Date.UTC(2026,11,12)+seconds*1000;
const iso=(seconds:number)=>new Date(time(seconds)).toISOString();
function weekly(observed:number,start:number,used:number,source:QuotaPoint["source"]="quota-api"):QuotaPoint{
  return {authIndex:"one",accountName:"One",planType:null,scope:"main",scopeLabel:"Codex",
    kind:"weekly",durationSeconds:604800,source,resetEstimated:false,intervalMs:600000,
    observedAt:iso(observed),startAt:iso(start),endAt:iso(start+604800),usedPercent:used,remainingPercent:100-used};
}

test("early refill during inactivity ends the old window before the next request",()=>{
  const polls=[weekly(13200,-54000,30),weekly(13800,-54000,32),weekly(14400,14400,0),weekly(15000,15001,0)];
  const active=windowsFor(polls);
  expect(active).toHaveLength(1);
  expect(active[0]).toMatchObject({effectiveEnd:time(14400),refill:{after:time(13800),by:time(14400)}});
  const points=[...polls,weekly(31604,31606,0,"response-header"),weekly(31657,31614,2,"response-header"),weekly(31800,31614,2)];
  const windows=windowsFor([...points].reverse());
  expect(windows).toHaveLength(2);
  expect(windows[0].refill).toEqual(active[0].refill);
  expect(windows[1].start).toBe(time(31614));
  const rows=estimateWindows(points,[{authIndex:"one",timestamp:iso(13800),cost:{usd:1}}]);
  expect(rows).toHaveLength(2);
  expect(rows[1]).toMatchObject({effectiveEnd:time(14400),usd:50});
});

test("moving full readings do not create windows, but a fixed full schedule does",()=>{
  expect(windowsFor([weekly(0,0,0),weekly(600,601,0)])).toHaveLength(0);
  expect(windowsFor([weekly(0,0,0),weekly(600,0,0)])).toHaveLength(1);
});

test("header-only boundary drift stays grouped without hiding a later reset",()=>{
  const points=[weekly(0,0,0,"response-header"),weekly(50,6,5,"response-header"),weekly(100,8,7,"response-header"),weekly(600,600,0,"response-header")];
  const windows=windowsFor(points);
  expect(windows).toHaveLength(1);
  expect(windows[0].points).toHaveLength(3);
  expect(windows[0].effectiveEnd).toBe(time(600));
});

test("moving polls confirm a refill first reported with the old boundary",()=>{
  const points=[weekly(100,0,30),weekly(200,0,0),weekly(800,800,0),weekly(1400,1400,0)];
  expect(windowsFor(points)[0]).toMatchObject({effectiveEnd:time(200),refill:{after:time(100),by:time(200)}});
});

test("unknown moving polls neither start windows nor prove a refill",()=>{
  const unknown={...weekly(200,200,0),usedPercent:null,remainingPercent:null};
  const windows=windowsFor([weekly(100,0,30),unknown,weekly(800,800,0)]);
  expect(windows).toHaveLength(1);
  expect(windows[0].refill).toEqual({after:time(100),by:time(800)});
});

test("a header baseline just before the API anchor supports a priced estimate",()=>{
  const points=[weekly(100,100,0,"response-header"),weekly(150,108,2)];
  const rows=estimateWindows(points,[{authIndex:"one",timestamp:iso(130),cost:{usd:1}}]);
  expect(rows[0]).toMatchObject({start:time(108),consumed:2,usd:50});
});

test("an old-boundary refill survives an unknown poll and resumed consumption",()=>{
  const unknown={...weekly(800,800,0),usedPercent:null,remainingPercent:null};
  const points=[weekly(100,0,30),weekly(200,0,0),unknown,weekly(1450,1400,5,"response-header")];
  expect(windowsFor(points)[0]).toMatchObject({effectiveEnd:time(200),refill:{after:time(100),by:time(200)}});
});

test("prior-window requests cannot explain a drop after a drifted baseline",()=>{
  const points=[weekly(50,0,30),weekly(92,100,2),weekly(110,100,10),weekly(120,100,20)];
  const requests=[95,115].map(t=>({authIndex:"one",timestamp:iso(t),cost:{usd:10}}));
  expect(estimateWindows(points,requests)[0]).toMatchObject({consumed:10,cost:10,usd:100});
});
