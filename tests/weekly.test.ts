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

test.each([1,3,7,14,30,31,90])("panning keeps a %i-day span, batches wheel events and reverses fractional drags",async days=>{
  const {bindWeeklyPan}=await import("../src/web/weekly-pan");
  const original=globalThis.requestAnimationFrame;
  const frames:FrameRequestCallback[]=[];
  globalThis.requestAnimationFrame=callback=>frames.push(callback);
  try{
    const span=days*86400000;
    let from=0;
    const read=()=>({from,to:from+span});
    const range={read,reset(){},pan(delta:number){from+=delta;return read();}};
    const root:any={dataset:{pannable:"true",start:"0",end:String(span)},setPointerCapture(){}};
    const target={closest:()=>({querySelector:()=>({getScreenCTM:()=>({a:1})})})};
    bindWeeklyPan(root,range,(start,end)=>expect(end-start).toBe(span));
    root.onpointerdown({target,button:0,isPrimary:true,pointerId:1,clientX:100});
    for(let i=1;i<=10;i++){
      root.onpointermove({pointerId:1,clientX:100+22*i});
      frames.shift()!(0);
    }
    root.onpointerup({pointerId:1});
    expect(from).toBe(-Math.round(220*span/886));
    const wheel={target,deltaX:0,deltaY:110,preventDefault(){}};
    root.onwheel(wheel);
    expect(frames).toHaveLength(0);
    root.onwheel({...wheel,shiftKey:true});
    root.onwheel({...wheel,deltaX:110,deltaY:0});
    expect(frames).toHaveLength(1);
    frames.shift()!(0);
    expect(from).toBe(0);
  }finally{
    globalThis.requestAnimationFrame=original;
  }
});

test("weekly scale stays fixed during a pan and settles to the new dollar range",async()=>{
  const {interpolateScale}=await import("../src/web/weekly");
  const small={max:60,ticks:[0,20,40,60]},large={max:125,ticks:[0,25,50,75,100,125]};
  for(const [initial,target] of [[small,large],[large,small]]){
    expect(interpolateScale(initial,target,0)).toEqual(initial);
    const middle=interpolateScale(initial,target,.5);
    expect(middle.max).toBe(92.5);
    expect(middle.ticks.every(t=>t<=middle.max)).toBe(true);
    expect(interpolateScale(initial,target,1)).toEqual(target);
  }
});

test("hourly USD stacks isolate accounts, clip partial hours and count missing prices",async()=>{
  const {hourlyCosts}=await import("../src/web/hourly-cost");
  const row=(time:number,authIndex="a")=>({timestamp:new Date(time).toISOString(),authIndex,cost:{usd:6,parts:{input:1,output:2,cache:3}}});
  const read=hourlyCosts([row(0),row(100),row(200),row(300,"b"),row(3600000),row(3600100),{...row(400),cost:{usd:null}}]);
  expect(read("a",100,3600100)).toEqual([
    {start:0,input:2,output:4,cache:6,total:12,missing:1},
    {start:3600000,input:1,output:2,cache:3,total:6,missing:0}
  ]);
});
