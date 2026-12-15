import { execFileSync } from "node:child_process";

export function buildVersion(env:Record<string,string|undefined>=process.env){
  if(env.GITHUB_ACTIONS==="true" && env.GITHUB_REF_TYPE==="tag" && env.GITHUB_REF_NAME){
    return env.GITHUB_REF_NAME;
  }
  const hash=execFileSync("git",["rev-parse","--short","HEAD"],{cwd:import.meta.dir,encoding:"utf8"}).trim();
  return `dev-${hash}`;
}

export const version=buildVersion();
