import { startServer } from "./server";
import type { Assets } from "./api/handler";
export async function runApp(assets:Assets){
  const app=await startServer(undefined,assets);
  console.log(`CPA usage: ${app.server.url}`);
  const stop=()=>{void app.close().then(()=>process.exit(0)).catch(()=>process.exit(1));};
  process.once("SIGINT",stop);process.once("SIGTERM",stop);
  return app;
}
