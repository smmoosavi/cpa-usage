import {expect,test} from "bun:test";
import {weekUsage} from "../src/web/weekly";
import type {WindowValue} from "../src/web/value";

test("weekly steps isolate accounts, clip crossing windows and count resets once",()=>{
  const week:WindowValue={account:"a",name:"A",kind:"weekly",start:10,end:100,effectiveEnd:90,
    usd:100,lowerUsd:null,upperUsd:null,reason:"",requests:0,observations:0,consumed:0,cost:0,assumed:0};
  const short={...week,kind:"5-hour",start:0,end:50,effectiveEnd:40,usd:20};
  const request=(time:number,usd:number|null,authIndex="a")=>({timestamp:new Date(time).toISOString(),authIndex,cost:{usd}});
  const data=weekUsage(week,[week,short,{...short,start:40,end:120,effectiveEnd:120,usd:null}],[
    request(40,5),request(9,10),request(10,3),request(90,20),request(50,null),request(20,8,"b")
  ]);
  expect(data.total).toBe(8);
  expect(data.missing).toBe(1);
  expect(data.boxes).toEqual([
    {start:10,stop:40,base:0,used:3,capacity:20},
    {start:40,stop:90,base:3,used:5,capacity:null}
  ]);
});
