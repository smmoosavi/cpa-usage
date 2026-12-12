import { startServer } from "./server";
import type { Assets } from "./api/handler";
import { loadConfig } from "./config";
export async function runApp(assets:Assets){
  const config=loadConfig(process.env,process.cwd(),process.argv.slice(2));
  const app=await startServer(config,assets);
  console.log(`CPA usage: ${app.server.url}`);
  console.log(config.collect?"Collection enabled":"Report-only mode: collection disabled");
  const stop=()=>{void app.close().then(()=>process.exit(0)).catch(()=>process.exit(1));};
  process.once("SIGINT",stop);process.once("SIGTERM",stop);
  return app;
}
