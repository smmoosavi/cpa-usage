import {expect,test} from "bun:test";
import {numberAxis,timeAxis} from "../src/web/chart-axes";

test("numeric axes cover the maximum with round, evenly spaced ticks",()=>{
  for(const maximum of [34.86,38.35,40]){
    expect(numberAxis(maximum).ticks).toEqual([0,10,20,30,40]);
  }
  expect(numberAxis(40.01).max).toBe(50);
  expect(numberAxis(0).max).toBe(1);
  expect(numberAxis(.00383).ticks).toEqual([0,.001,.002,.003,.004]);
  expect(numberAxis(.3).max).toBe(.3);
  expect(numberAxis(98765).max).toBe(100000);
});

test("UTC ticks enclose irregular windows and land on whole days or hours",()=>{
  const day=86400000,base=Date.parse("2026-12-11T00:00:00Z");
  expect(timeAxis(Date.parse("2026-12-11T15:46Z"),Date.parse("2026-12-15T03:04Z")))
    .toEqual([0,1,2,3,4,5].map(i=>base+i*day));
  expect(timeAxis(Date.parse("2026-12-11T22:17Z"),Date.parse("2026-12-12T03:17Z")))
    .toEqual([22,23,24,25,26,27,28].map(i=>base+i*3600000));
  expect(timeAxis(base,base+1)).toEqual([base,base+1]);
});

test("long ranges align to month boundaries across leap day",()=>{
  const ticks=timeAxis(Date.parse("2024-01-17"),Date.parse("2024-05-19"));
  expect(ticks.map(time=>new Date(time).toISOString().slice(0,10)))
    .toEqual(["2024-01-01","2024-02-01","2024-03-01","2024-04-01","2024-05-01","2024-06-01"]);
});
