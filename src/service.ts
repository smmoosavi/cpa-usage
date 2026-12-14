import { logger } from "./logger";
import { mkdir, realpath, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { homedir } from "node:os";
import { collectionOverride } from "./config";

const name="cpa-usage.service";
const actions=["install","uninstall","info","status","start","stop","restart","enable","disable"];
export const serviceUsage=`Usage: cpa-usage service <${actions.join("|")}>\n       cpa-usage service install [--collect[=BOOL] | --no-collect[=BOOL]]\n\nManages a systemd user service. Install writes the unit and reloads systemd.\nCollection flags are passed to the service; omitted flags leave .env in control.\nUse service enable to start at login, and service start to start now.`;

function escapePath(value:string){
  if(/[\r\n\0]/.test(value))throw new Error("Service paths cannot contain newlines or null bytes");
  return value.replace(/%/g,"%%");
}
function quote(value:string){
  return '"'+escapePath(value).replace(/\\/g,"\\\\").replace(/"/g,'\\"')+'"';
}
export function serviceUnit(directory:string,app:string,bun:string,args:string[]=[]){
  return `[Unit]\nDescription=CPA usage\n\n[Service]\nWorkingDirectory=${escapePath(directory)}/.\nExecStart=:${[bun,app,...args].map(quote).join(" ")}\nRestart=always\nRestartSec=5\nTimeoutStopSec=45\n\n[Install]\nWantedBy=default.target\n`;
}
export async function runService(args:string[]){
  if(!actions.includes(args[0]!)||(args[0]!=="install"&&args.length!==1)){
    logger.error(serviceUsage);return 2;
  }
  if(args[0]==="install"){
    try{collectionOverride(args.slice(1));}
    catch(error){logger.error(`${error instanceof Error?error.message:"Invalid install arguments"}\n\n${serviceUsage}`);return 2;}
  }
  if(process.platform!=="linux")throw new Error("Service commands require Linux with systemd");
  const configHome=process.env.XDG_CONFIG_HOME||join(homedir(),".config");
  if(!isAbsolute(configHome))throw new Error("XDG_CONFIG_HOME must be an absolute path");
  const path=join(configHome,"systemd","user",name),action=args[0]!;
  if(action==="info"){
    logger.info(`Service: ${path}\nInstalled: ${await Bun.file(path).exists()?"yes":"no"}`);
    if(await Bun.file(path).exists())logger.info(await Bun.file(path).text());
    return 0;
  }
  const systemctl=async(command:string[])=>await Bun.spawn(["systemctl","--user",...command],{stdin:"inherit",stdout:"inherit",stderr:"inherit"}).exited;
  if(action==="uninstall"){
    if(!await Bun.file(path).exists()){logger.info(`Service is not installed at ${path}`);return 0;}
    for(const command of ["stop","disable"]){
      const code=await systemctl([command,name]);
      if(code!==0)return code;
    }
    await unlink(path);
    logger.info(`Removed ${path}`);
    return await systemctl(["daemon-reload"]);
  }
  if(action==="install"){
    const app=await realpath(resolve(process.argv[1]!));
    if(/\.[cm]?[jt]s$/.test(app))throw new Error("Build the app first, then run ./cpa-usage service install");
    const unit=serviceUnit(dirname(app),app,await realpath(process.execPath),args.slice(1));
    await mkdir(dirname(path),{recursive:true});
    await Bun.write(path,unit);
    logger.info(`Installed ${path}`);
  }
  const command=action==="install"?["daemon-reload"]:[action,name];
  return await systemctl(command);
}
