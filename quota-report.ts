import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { extractQuota, type QuotaPoint, type QuotaSnapshot } from "./quota-model";

export async function generateQuotaReport(inputDirectory = process.env.CPA_QUOTA_DIR ?? "quota", outputDirectory = process.env.CPA_QUOTA_REPORT_DIR ?? "report") {
  const points: QuotaPoint[] = [];
  const warnings: string[] = [];
  let filesRead = 0;
  for (const file of (await Array.fromAsync(new Bun.Glob("*.json").scan({ cwd: inputDirectory, onlyFiles: true }))).sort()) {
    try {
      const snapshot: QuotaSnapshot = JSON.parse(await readFile(join(inputDirectory, file), "utf8"));
      if (snapshot.version !== 1 || !snapshot.account?.authIndex || !snapshot.responses?.usage) throw new Error("Unrecognized snapshot format");
      const extracted = extractQuota(snapshot);
      points.push(...extracted);
      if (!extracted.length) warnings.push(`${file}: no usable quota windows`);
      for (const [kind, response] of Object.entries(snapshot.responses)) if (response.error) warnings.push(`${file}: ${kind}: ${response.error}`);
      filesRead++;
    } catch { warnings.push(`${file}: could not read quota snapshot`); }
  }
  points.sort((a,b) => a.observedAt.localeCompare(b.observedAt));
  const data = { version: 1, generatedAt: new Date().toISOString(), filesRead, points, warnings };
  const template = await readFile(new URL("./quota-report.html", import.meta.url), "utf8");
  const marker = '<script id="quota-data" type="application/json">null</script>';
  if (!template.includes(marker)) throw new Error("Quota report template is missing its data placeholder.");
  const json = JSON.stringify(data).replace(/[<>&\u2028\u2029]/g, character => `\\u${character.charCodeAt(0).toString(16).padStart(4,"0")}`);
  await mkdir(outputDirectory, { recursive: true });
  await Bun.write(join(outputDirectory, "quota.json"), JSON.stringify(data, null, 2) + "\n");
  await Bun.write(join(outputDirectory, "quota.html"), template.replace(marker, () => `<script id="quota-data" type="application/json">${json}</script>`));
  return data;
}

if (import.meta.main) {
  try {
    const output = process.argv[3] ?? process.env.CPA_QUOTA_REPORT_DIR ?? "report";
    const data = await generateQuotaReport(process.argv[2] ?? process.env.CPA_QUOTA_DIR ?? "quota", output);
    console.log(`Extracted ${data.points.length} quota observations from ${data.filesRead} snapshots. Report: ${join(output,"quota.html")}`);
    for (const warning of data.warnings) console.warn(warning);
  } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
}
