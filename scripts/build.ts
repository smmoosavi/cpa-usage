import { version } from "./version";
import { logger } from "../src/logger";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { buildAssets } from "./assets";
const root=join(import.meta.dir,"..");
export async function buildArtifact(destination=join(root,"cpa-usage")){
  const temporary=await mkdtemp(join(root,".cpa-build-"));
  try{
    const assets=await buildAssets(true),entry=join(temporary,"entry.ts");
    await Bun.write(entry,`import {runApp} from "../src/main"; await runApp(${JSON.stringify(assets)},${JSON.stringify(version)});`);
    const result=await Bun.build({entrypoints:[entry],target:"bun",packages:"bundle",minify:true});
    if(!result.success)throw new AggregateError(result.logs,"Server build failed");
    if(result.outputs.length!==1)throw new Error("Expected one JavaScript artifact");
    await Bun.write(destination,"#!/usr/bin/env bun\n"+await result.outputs[0].text());await chmod(destination,0o755);
    return destination;
  }finally{await rm(temporary,{recursive:true,force:true});}
}
if(import.meta.main){const path=await buildArtifact();logger.info(`Built ${path} (${Bun.file(path).size.toLocaleString()} bytes). Requires Bun; no package installation.`);}
