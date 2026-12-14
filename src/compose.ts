import { logger } from "./logger";
import { realpath, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

export const composeUsage="Usage: cpa-usage compose init\n\nCreate compose.yaml beside the built app. Set HOST_UID and HOST_GID in .env. Existing files are preserved.";

export async function runCompose(args:string[]){
  if(args.length!==1||args[0]!=="init"){logger.error(composeUsage);return 2;}
  if(process.platform!=="linux")throw new Error("This Compose template uses Linux host networking");
  const app=await realpath(resolve(process.argv[1]!));
  if(/\.[cm]?[jt]s$/.test(app))throw new Error("Build the app first, then run ./cpa-usage compose init");
  const path=join(dirname(app),"compose.yaml");
  const mount=JSON.stringify(`./${basename(app).replace(/\$/g,"$$$$")}:/app/cpa-usage:ro`);
  const content=`services:
  cpa-usage:
    image: oven/bun:1.4.4
    user: "\${HOST_UID:?Set HOST_UID in .env}:\${HOST_GID:?Set HOST_GID in .env}"
    working_dir: /app
    command: ["bun", "/app/cpa-usage"]
    network_mode: host
    restart: unless-stopped
    stop_grace_period: 45s
    volumes:
      - ${mount}
      - ./.env:/app/.env:ro
      - ./data:/app/data
`;
  try{await writeFile(path,content,{flag:"wx"});}
  catch(error){if((error as NodeJS.ErrnoException).code==="EEXIST")throw new Error(`Already exists: ${path}. File left unchanged.`);throw error;}
  const color=Boolean(process.stdout.isTTY)&&process.env.NO_COLOR===undefined;
  const style=(code:number,text:string)=>color?`\x1b[${code}m${text}\x1b[0m`:text;
  logger.info(`
${style(32,"Created compose.yaml")}
  ${path}

${style(1,"Next steps")}
Run these from ${dirname(app)}:

${style(1,"1. Add your user IDs to .env")}
   ${style(36,`printf '\\nHOST_UID=%s\\nHOST_GID=%s\\n' "$(id -u)" "$(id -g)" >> .env`)}

${style(1,"2. Set your CPA management password in .env")}
   MANAGEMENT_PASSWORD=your-cpa-management-password

${style(1,"3. Create the data directory and start")}
   ${style(36,"mkdir -p data")}
   ${style(36,"docker compose up -d")}
`);
  return 0;
}
