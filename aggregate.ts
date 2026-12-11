import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { extract, summarize, type Usage } from "./src/models/usage";
export { extract, summarize } from "./src/models/usage";

function group(records: Usage[], key: (record: Usage) => string) {
  const groups = new Map<string, Usage[]>();
  for (const record of records) {
    const name = key(record);
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name)!.push(record);
  }
  return Object.fromEntries([...groups].sort(([a], [b]) => a.localeCompare(b)).map(([name, rows]) => [name, summarize(rows)]));
}

export async function generateReport(inputDirectory: string, outputDirectory: string) {
  const files = (await Array.fromAsync(new Bun.Glob("*.json").scan({ cwd: inputDirectory, onlyFiles: true }))).sort();
  const records: Usage[] = [];
  const warnings: string[] = [];
  let filesRead = 0;
  for (const file of files) {
    let rows: unknown;
    try {
      rows = JSON.parse(await readFile(join(inputDirectory, file), "utf8"));
      if (!Array.isArray(rows)) throw new Error("Expected a JSON array");
    } catch {
      warnings.push(`${file}: could not read a JSON array (the file may still be writing)`);
      continue;
    }
    filesRead++;
    for (const [index, raw] of (rows as unknown[]).entries()) {
      if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
        warnings.push(`${file}: item ${index + 1} is not an object`);
        continue;
      }
      records.push(extract(raw));
    }
  }
  records.sort((a, b) => (a.timestamp ?? "").localeCompare(b.timestamp ?? ""));
  const summary = {
    generatedAt: new Date().toISOString(), filesFound: files.length, filesRead, warnings,
    totals: summarize(records),
    byModel: group(records, record => record.model),
    byProvider: group(records, record => record.provider),
    byDay: group(records, record => record.timestamp?.slice(0, 10) ?? "Unknown"),
    byHour: group(records, record => record.timestamp ? `${record.timestamp.slice(0, 13)}:00:00Z` : "Unknown"),
  };
  const template = await readFile(new URL("./report.html", import.meta.url), "utf8");
  const marker = '<script id="report-data" type="application/json">null</script>';
  if (!template.includes(marker)) throw new Error("Report template is missing its data placeholder.");
  const embedded = JSON.stringify({ records, summary }).replace(/[<>&\u2028\u2029]/g, character => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`);
  await mkdir(outputDirectory, { recursive: true });
  await Bun.write(join(outputDirectory, "usages.json"), JSON.stringify(records, null, 2) + "\n");
  await Bun.write(join(outputDirectory, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
  await Bun.write(join(outputDirectory, "index.html"), template.replace(marker, () => `<script id="report-data" type="application/json">${embedded}</script>`));
  return summary;
}

if (import.meta.main) {
  try {
    const input = process.argv[2] ?? process.env.CPA_USAGE_DIR ?? "usage";
    const output = process.argv[3] ?? "report";
    const summary = await generateReport(input, output);
    console.log(`Extracted ${summary.totals.requests} requests from ${summary.filesRead}/${summary.filesFound} files. Report: ${join(output, "index.html")}`);
    for (const warning of summary.warnings) console.warn(warning);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
