import { logger } from "./logger";
import { startServer } from "./server";
import type { Assets } from "./api/handler";
import { loadConfig, type Config } from "./config";
import { runService, serviceUsage } from "./service";
import { runCompose, composeUsage } from "./compose";
const usage=`Usage: cpa-usage [options]

  cpa-usage service <install|uninstall|info|status|start|stop|restart|enable|disable>
  cpa-usage compose init

Options:
  -h, --help           Show this help and exit
  --version            Show the build version and exit
  --collect[=BOOL]     Enable collection (default)
  --no-collect[=BOOL]  Disable collection for report-only mode

Environment:
  COLLECT=BOOL         Enable or disable collection
  NO_COLLECT=BOOL      Negated collection setting; overrides COLLECT
  PRICING=BOOL         Download API prices (default: true); saved prices work offline
  DATA_DIR=PATH        Local data directory (default: ./data)
  HOST=ADDRESS        Listen address (default: 127.0.0.1)
  PORT=NUMBER         Listen port (default: 41053)
  LOG_LEVEL=LEVEL     debug, info (default), warn, or error
  MANAGEMENT_PASSWORD CPA management password; not needed in report-only mode
  CPA_MANAGEMENT_URL  CPA management API URL

BOOL accepts true, false, 1, or 0. --no-collect=false enables collection.
CLI flags override the environment; the last collection flag wins.`;
export async function runApp(assets:Assets,version:string){
  const args=process.argv.slice(2);
  if(args[0]==="--version"){logger.raw(version);return;}
  if(args.includes("--help")||args.includes("-h")){logger.info(args[0]==="service"?serviceUsage:args[0]==="compose"?composeUsage:usage);return;}
  if(args[0]==="compose"){
    try{process.exitCode=await runCompose(args.slice(1));}
    catch(error){logger.error(error instanceof Error?error.message:"Compose command failed");process.exitCode=1;}
    return;
  }
  if(args[0]==="service"){
    try{process.exitCode=await runService(args.slice(1));}
    catch(error){logger.error(error instanceof Error?error.message:"Service command failed");process.exitCode=1;}
    return;
  }
  let config:Config;
  try{config=loadConfig(process.env,process.cwd(),args);}
  catch(error){logger.error(`${error instanceof Error?error.message:"Invalid configuration"}\n\n${usage}`);process.exitCode=2;return;}
  let app:Awaited<ReturnType<typeof startServer>>;
  try{app=await startServer(config,assets);}
  catch(error){logger.error(error instanceof Error?error.message:"Unable to start CPA usage");process.exitCode=1;return;}
  logger.info(`CPA usage: ${app.server.url}`);
  logger.info(config.collect?"Collection enabled":"Report-only mode: collection disabled");
  const stop=()=>{void app.close().then(()=>process.exit(0)).catch(()=>process.exit(1));};
  process.once("SIGINT",stop);process.once("SIGTERM",stop);
  return app;
}
