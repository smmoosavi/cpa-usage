import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extract, generateReport, summarize } from "./aggregate";

test("canonical token counts take precedence without adding token subsets twice", () => {
  const usage = extract({
    timestamp: "2026-12-12T00:00:00+08:00",
    tokens: { input_tokens: 999, output_tokens: 999, total_tokens: 1998, cached_tokens: 999 },
    token_breakdown: { total_tokens: 110, input: { total_tokens: 100, cache_read_tokens: 80, cache_write_tokens: 5 }, output: { total_tokens: 10, reasoning_tokens: 4 } },
  });
  expect(usage).toMatchObject({ timestamp: "2026-12-11T16:00:00.000Z", input: 100, output: 10, total: 110, cached: 80, cacheWrite: 5, reasoning: 4 });
});

test("legacy counts and missing measurements produce correct totals and averages", () => {
  const rows = [extract({ tokens: { input_tokens: 10, output_tokens: 5, cached_tokens: 7 }, latency_ms: 100, ttft_ms: 0 }), extract({ failed: true, latency_ms: -1, timestamp: "invalid" })];
  expect(summarize(rows)).toMatchObject({ requests: 2, failures: 1, total: 15, cached: 7, averageLatencyMs: 100, averageTtftMs: 0 });
  expect(rows[1].timestamp).toBeNull();
  expect(summarize([]).averageLatencyMs).toBeNull();
});

test("report handles empty batches and bad data, excludes secrets, and safely embeds labels", async () => {
  const root = await mkdtemp(join(tmpdir(), "cpa-aggregate-test-"));
  try {
    const input = join(root, "input"), output = join(root, "report");
    const malicious = '</script><script>alert("test")</script>';
    await Bun.write(join(input, "one.json"), JSON.stringify([{ model: malicious, provider: "codex", tokens: { total_tokens: 12 }, api_key: "SECRET_VALUE", response_headers: { authorization: "SECRET_HEADER" } }, null]));
    await Bun.write(join(input, "empty.json"), "[]");
    await Bun.write(join(input, "broken.json"), "[");
    await Bun.write(join(input, "object.json"), "{}");
    const result = await generateReport(input, output);
    expect(result).toMatchObject({ filesFound: 4, filesRead: 2, totals: { requests: 1, total: 12 } });
    expect(result.warnings).toHaveLength(3);
    expect(result.byModel[malicious].requests).toBe(1);
    expect(result.byDay.Unknown.requests).toBe(1);
    const html = await readFile(join(output, "index.html"), "utf8");
    expect(html).not.toContain(malicious);
    const embedded = html.match(/<script id="report-data" type="application\/json">([\s\S]*?)<\/script>/)?.[1];
    expect(embedded).toBeDefined();
    const payload = JSON.parse(embedded!);
    expect(payload.records).toHaveLength(1);
    expect(payload.records[0]).toMatchObject({ model: malicious, total: 12 });
    expect(payload.summary.totals.requests).toBe(1);
    for (const file of ["index.html", "summary.json", "usages.json"]) {
      const text = await readFile(join(output, file), "utf8");
      expect(text).not.toContain("SECRET_VALUE");
      expect(text).not.toContain("SECRET_HEADER");
    }
    expect(JSON.parse(await readFile(join(output, "usages.json"), "utf8"))[0].model).toBe(malicious);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("daily and hourly summaries retain disjoint token components and keep dates separate", async () => {
  const root = await mkdtemp(join(tmpdir(), "cpa-hourly-test-"));
  try {
    await Bun.write(join(root,"input","batch.json"),JSON.stringify([
      { timestamp:"2026-12-11T23:10:00Z", token_breakdown:{ total_tokens:115, unclassified_tokens:5, input:{total_tokens:100,uncached_tokens:20,cache_read_tokens:60,cache_write_tokens:20},output:{total_tokens:10,reasoning_tokens:4} } },
      { timestamp:"2026-12-11T23:50:00Z",tokens:{input_tokens:40,cached_tokens:10,output_tokens:5} },
      { timestamp:"2026-12-12T23:10:00Z",tokens:{output_tokens:7} },
      { timestamp:"2026-12-12T02:05:00+02:00",tokens:{input_tokens:3} },
    ]));
    const result = await generateReport(join(root,"input"),join(root,"report"));
    expect(result.byDay["2026-12-11"].total).toBe(160);
    expect(result.byDay["2026-12-12"].total).toBe(10);
    expect(result.byHour["2026-12-11T23:00:00Z"]).toMatchObject({total:160,uncached:50,cached:70,cacheWrite:20,output:15,unclassified:5});
    expect(result.byHour["2026-12-12T23:00:00Z"].total).toBe(7);
    expect(result.byHour["2026-12-12T00:00:00Z"].total).toBe(3);
    expect(result.totals).toMatchObject({total:170,uncached:53,cached:70,cacheWrite:20,output:22,unclassified:5,reasoning:4});
    const rows = await Bun.file(join(root,"report","usages.json")).json();
    for (const row of rows) expect(row.uncached+row.cached+row.cacheWrite+row.output+row.unclassified).toBe(row.total);
  } finally { await rm(root,{recursive:true,force:true}); }
});

test("standalone report renders stacked daily/hourly bars, empty hours, legacy imports, and filtered totals", async () => {
  const { Script } = await import("node:vm");
  const html = await Bun.file(new URL("./report.html",import.meta.url)).text();
  class Element {
    children: Element[]=[]; dataset: Record<string,any>={}; style: Record<string,any>={};
    textContent=""; value=""; title=""; onchange?:()=>void;
    classList={toggle(){}};
    append(...children:Element[]){this.children.push(...children);}
    replaceChildren(...children:Element[]){this.children=children;}
    setAttribute(){} addEventListener(){}
  }
  const elements=new Map<string,Element>();
  const get=(id:string)=>{if(!elements.has(id))elements.set(id,new Element());return elements.get(id)!;};
  const records = [
    {timestamp:"2026-12-11T22:10:00Z",model:"one",token_breakdown:{total_tokens:110,input:{total_tokens:100,uncached_tokens:20,cache_read_tokens:60,cache_write_tokens:20},output:{total_tokens:10,reasoning_tokens:4}}},
    {timestamp:"2026-12-12T00:10:00Z",model:"two",input:40,cached:10,cacheWrite:5,output:5,total:45},
    {timestamp:null,model:"unknown",tokens:{total_tokens:7}},
  ];
  get("report-data").textContent=JSON.stringify({records});
  const script=html.match(/<script>\s*([\s\S]*?)<\/script>/)![1];
  new Script(script).runInNewContext({document:{getElementById:get,documentElement:new Element(),createElement:()=>new Element()},matchMedia:()=>({matches:false})});
  expect(get("message").textContent).toBe("");
  const bars=(id:string)=>get(id).children[0].children;
  expect(bars("activity").map(column=>column.dataset.bucket)).toEqual(["2026-12-11","2026-12-12","Unknown"]);
  expect(bars("hourly").map(column=>column.dataset.bucket)).toEqual(["2026-12-11T22:00:00Z","2026-12-11T23:00:00Z","2026-12-12T00:00:00Z","Unknown"]);
  const parts=(column:Element)=>Object.fromEntries(column.children[1].children[0].children.map(segment=>[segment.dataset.series,segment.dataset.tokens]));
  expect(parts(bars("hourly")[0])).toEqual({uncached:20,cached:60,cacheWrite:20,output:10});
  expect(parts(bars("hourly")[1])).toEqual({});
  expect(parts(bars("hourly")[2])).toEqual({uncached:25,cached:10,cacheWrite:5,output:5});
  expect(parts(bars("hourly")[3])).toEqual({unclassified:7});
  for(const column of bars("activity"))expect(Object.values(parts(column)).reduce((sum:number,value:any)=>sum+value,0)).toBe(column.dataset.total);
  get("model").value="two";get("model").onchange!();
  expect(bars("hourly")).toHaveLength(1);
  expect(bars("hourly")[0].dataset.total).toBe(45);
});
