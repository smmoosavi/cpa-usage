import {expect,test} from "bun:test";
import {valueChart} from "../src/web/value-chart";
import type {WindowValue} from "../src/web/value";

test("value charts use constant segments, truncate early resets, and shade unknown windows without zero estimates",()=>{
  const original=globalThis.document;
  class Element {
    attrs:Record<string,string>={};dataset={};textContent="";children:Element[]=[];
    constructor(public tag:string){}
    setAttribute(key:string,value:string){this.attrs[key]=value;}
    append(...children:Element[]){this.children.push(...children);}
  }
  (globalThis as any).document={createElement:(tag:string)=>new Element(tag),createElementNS:(_:string,tag:string)=>new Element(tag)};
  const row=(start:number,end:number,usd:number|null):WindowValue=>({account:"one",name:"Account",kind:"weekly",start,end,usd,lowerUsd:usd===null?null:usd*.9,upperUsd:usd===null?null:usd*1.1,cost:10,consumed:10,requests:1,observations:2,assumed:0,reason:usd===null?"Only one observation":""});
  try{
    const rounded=valueChart([{...row(0,4000,32.15),upperUsd:38.35}]) as Element;
    const chart=rounded.children[1].children[0];
    expect(chart.children.filter(child=>child.tag==="text"&&child.attrs.y!=="279").map(child=>child.textContent))
      .toEqual(["$0","$10","$20","$30","$40"]);
    expect(chart.children.find(child=>child.tag==="g")?.attrs["aria-label"]).toContain("$32.15");
    const panel=valueChart([row(0,2000,150),row(1000,3000,null),row(3000,4000,200)]) as Element;
    const svg=panel.children[1].children[0];
    const ranges=svg.children.filter(child=>child.tag==="g");
    expect(ranges).toHaveLength(3);
    const lines=ranges.flatMap(group=>group.children.filter(child=>child.tag==="line"&&child.attrs.stroke==="var(--chart-1)"));
    expect(lines).toHaveLength(2);
    expect(lines.every(line=>line.attrs.y1===line.attrs.y2)).toBe(true);
    expect(Number(lines[0].attrs.x2)).toBe(90+886/4);
    expect(Number(lines[0].attrs.y1)).toBeGreaterThan(Number(lines[1].attrs.y1));
    expect(ranges[1].children.some(child=>child.tag==="rect")).toBe(true);
    expect(ranges[1].attrs["aria-label"]).toContain("Unestimated");
    expect(ranges[0].attrs["aria-label"]).toContain("$150.00");
    expect(ranges[0].attrs["aria-label"]).toContain("Rounding bounds: $135.00 to $165.00");
    const band=ranges[0].children.find(child=>child.tag==="rect")!;
    expect(Number(band.attrs.height)).toBeGreaterThan(0);
    expect(Number(band.attrs.y)).toBeLessThan(Number(lines[0].attrs.y1));
    expect(ranges.every(range=>range.attrs.tabindex==="0")).toBe(true);
    expect(svg.children.some(child=>child.tag==="rect")).toBe(false);
    const separated=valueChart([row(3000,4000,200),{...row(0,3500,150),effectiveEnd:1000}]) as Element;
    const plot=separated.children[1].children[0];
    const gaps=plot.children.filter(child=>child.tag==="rect");
    expect(gaps).toHaveLength(1);
    expect(gaps[0].attrs).toMatchObject({x:String(90+886/4),width:"443",height:"228",fill:"var(--muted)",opacity:"0.08"});
    expect(plot.children.filter(child=>child.tag==="g")).toHaveLength(2);
    const empty=valueChart([row(0,1000,null)]) as Element;
    expect(empty.children.at(-1)?.textContent).toContain("No estimated windows yet");
    const unbounded=valueChart([{...row(0,1000,150),upperUsd:null}]) as Element;
    const unboundedRange=unbounded.children[1].children[0].children.find(child=>child.tag==="g")!;
    expect(unboundedRange.attrs["aria-label"]).toContain("no finite upper bound");
    expect(unboundedRange.children.some(child=>child.tag==="line"&&child.attrs["stroke-dasharray"]==="3 2")).toBe(true);
    expect(unboundedRange.children.some(child=>child.tag==="text")).toBe(false);
    const truncated=valueChart([{...row(0,2000,150),effectiveEnd:1000}]) as Element;
    const truncatedRange=truncated.children[1].children[0].children.find(child=>child.tag==="g")!;
    expect(truncatedRange.attrs["aria-label"]).toContain("1970-01-01 00:00:01 UTC");
  }finally{if(original)(globalThis as any).document=original;else delete (globalThis as any).document;}
});
