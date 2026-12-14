import { logger } from "./logger";

// Keep credentials and query values out of request logs.
export function requestPath(input:string) {
  try {const url=new URL(input);return `${url.origin}${url.pathname}`;}
  catch {return "[invalid URL]";}
}

export async function fetchWithLogging(url:string,init?:RequestInit,redact:(value:string)=>string=value=>value) {
  const started=performance.now(),method=init?.method??"GET";
  const target=redact(requestPath(url));
  logger.debug(`[request] --> ${method} ${target}`);
  try {
    const response=await fetch(url,init);
    logger.debug(`[request] <-- ${method} ${target} ${response.status} ${(performance.now()-started).toFixed(1)}ms`);
    return response;
  }catch(error){
    logger.debug(`[request] <-- ${method} ${target} failed ${(performance.now()-started).toFixed(1)}ms`);
    throw error;
  }
}
