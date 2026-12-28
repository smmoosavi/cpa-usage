import { version } from "./version";
import { join } from "node:path";
import type { Assets } from "../src/api/handler";
const root=join(import.meta.dir,"..");
export async function buildAssets(minify=false):Promise<Assets>{
  const browser=await Bun.build({entrypoints:[join(root,"src/web/app.ts")],target:"browser",minify});
  if(!browser.success)throw new AggregateError(browser.logs,"Browser build failed");
  if(browser.outputs.length!==1)throw new Error("Expected a single browser bundle");
  const template=await Bun.file(join(root,"src/web/index.html")).text();
  const html=template.replace("{{VERSION}}",()=>Bun.escapeHTML(version));
  return {
    "/":{body:html,contentType:"text/html;charset=utf-8"},
    "/usage":{body:html,contentType:"text/html;charset=utf-8"},
    "/quota":{body:html,contentType:"text/html;charset=utf-8"},
    "/weekly":{body:html,contentType:"text/html;charset=utf-8"},
    "/value":{body:html,contentType:"text/html;charset=utf-8"},
    "/sessions":{body:html,contentType:"text/html;charset=utf-8"},
    "/app.css":{body:await Bun.file(join(root,"src/web/style.css")).text(),contentType:"text/css;charset=utf-8"},
    "/app.js":{body:await browser.outputs[0].text(),contentType:"text/javascript;charset=utf-8"},
  };
}
