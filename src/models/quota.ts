type JsonObject = Record<string, any>;
export type QuotaAccount = { authIndex: string; accountId: string | null; name: string; planType: string | null };
export type QuotaResponse = { observedAt: string; statusCode: number | null; raw: string | null; error: string | null };
export type QuotaSnapshot = {
  version: 1; observedAt: string; intervalMs: number; account: QuotaAccount;
  responses: { usage: QuotaResponse; subscription: QuotaResponse; resetCredits: QuotaResponse };
};
export type QuotaPoint = {
  source: "response-header" | "quota-api";
  resetEstimated: boolean;
  observedAt: string; intervalMs: number; authIndex: string; accountName: string; planType: string | null;
  scope: string; scopeLabel: string; kind: string; durationSeconds: number;
  startAt: string; endAt: string; usedPercent: number | null; remainingPercent: number | null;
};
const object = (value: unknown): JsonObject => value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
const text = (value: unknown): string | null => typeof value === "string" && value.trim() ? value.trim() : null;
const number = (value: unknown): number | null => {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && !value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};
const parseBody = (value: unknown): JsonObject => object(typeof value === "string" ? JSON.parse(value) : value);

export function quotaAccounts(files: unknown): QuotaAccount[] {
  if (!Array.isArray(files)) throw new Error("Credential response must contain a files array.");
  const accounts = new Map<string, QuotaAccount>();
  for (const raw of files) {
    const file = object(raw);
    if (file.disabled === true || file.disabled === "true") continue;
    if (String(file.quota_provider ?? file.provider ?? file.type).toLowerCase() !== "codex") continue;
    const authIndex = text(file.auth_index ?? file.authIndex);
    if (!authIndex) continue;
    const metadata = object(file.metadata), attributes = object(file.attributes);
    let accountId: string | null = null, planType: string | null = null;
    for (const source of [file, metadata, attributes]) {
      let idToken = object(source.id_token);
      if (typeof source.id_token === "string") {
        try { idToken = parseBody(source.id_token); }
        catch { try { idToken = JSON.parse(Buffer.from(source.id_token.split(".")[1], "base64url").toString()); } catch {} }
      }
      const tokenAuth = object(idToken["https://api.openai.com/auth"] ?? idToken);
      accountId ??= text(source.chatgpt_account_id ?? source.chatgptAccountId ?? tokenAuth.chatgpt_account_id);
      planType ??= text(source.plan_type ?? source.planType ?? tokenAuth.plan_type ?? tokenAuth.chatgpt_plan_type);
    }
    accounts.set(authIndex, { authIndex, accountId, name: text(file.label) ?? text(file.name) ?? authIndex, planType });
  }
  return [...accounts.values()];
}

export function responseBody(response: QuotaResponse): JsonObject | null {
  if (response.statusCode === null || response.statusCode < 200 || response.statusCode >= 300 || response.raw === null) return null;
  try {
    const envelope = JSON.parse(response.raw);
    const upstream = Number(envelope.status_code);
    if (!Number.isFinite(upstream) || upstream < 200 || upstream >= 300) return null;
    return parseBody(envelope.body);
  } catch { return null; }
}

export function extractQuota(snapshot: QuotaSnapshot): QuotaPoint[] {
  const payload = responseBody(snapshot.responses.usage);
  if (!payload) return [];
  const observed = Date.parse(snapshot.responses.usage.observedAt);
  if (!Number.isFinite(observed)) throw new Error("Invalid quota observation time.");
  const limits: { scope: string; label: string; info: JsonObject }[] = [
    { scope: "main", label: "Codex", info: object(payload.rate_limit ?? payload.rateLimit) },
    { scope: "code-review", label: "Code review", info: object(payload.code_review_rate_limit ?? payload.codeReviewRateLimit) },
  ];
  const additional = payload.additional_rate_limits ?? payload.additionalRateLimits;
  if (Array.isArray(additional)) for (const [index, raw] of additional.entries()) {
    const entry = object(raw);
    const name = text(entry.limit_name ?? entry.limitName ?? entry.metered_feature ?? entry.meteredFeature) ?? `Additional ${index + 1}`;
    limits.push({ scope: `additional:${name}`, label: name, info: object(entry.rate_limit ?? entry.rateLimit) });
  }
  const points: QuotaPoint[] = [];
  for (const { scope, label, info } of limits) {
    for (const raw of [info.primary_window ?? info.primaryWindow, info.secondary_window ?? info.secondaryWindow]) {
      const window = object(raw);
      const point=extractWindow(window,{source:"quota-api",observedAt:new Date(observed).toISOString(),intervalMs:snapshot.intervalMs,authIndex:snapshot.account.authIndex,accountName:snapshot.account.name,planType:text(payload.plan_type ?? payload.planType) ?? snapshot.account.planType,scope,scopeLabel:label});
      if(point)points.push(point);
    }
  }
  return points;
}

type WindowContext=Pick<QuotaPoint,"source"|"observedAt"|"intervalMs"|"authIndex"|"accountName"|"planType"|"scope"|"scopeLabel">;
function extractWindow(window:JsonObject,context:WindowContext):QuotaPoint|null{
  const duration = number(window.limit_window_seconds ?? window.limitWindowSeconds);
  if (duration === null || duration <= 0) return null;
  const reset = window.reset_at ?? window.resetAt;
  const numericReset = number(reset);
  let end = numericReset !== null ? numericReset * (numericReset < 1e12 ? 1000 : 1) : typeof reset === "string" ? Date.parse(reset) : NaN;
  const resetEstimated=!Number.isFinite(end);
  if (!Number.isFinite(end)) {
    const offset = number(window.reset_after_seconds ?? window.resetAfterSeconds);
    if (offset === null) return null;
    end = Date.parse(context.observedAt) + offset * 1000;
  }
  const start = end - duration * 1000;
  if (!Number.isFinite(start) || Math.abs(start) > 8.64e15 || Math.abs(end) > 8.64e15) return null;
  const used = number(window.used_percent ?? window.usedPercent);
  const usedPercent = used === null ? null : Math.max(0, Math.min(100, used));
  const kind = duration === 18000 ? "5-hour" : duration === 604800 ? "weekly" : duration >= 2419200 && duration <= 2678400 ? "monthly" : `${duration / 3600}-hour`;
  return {
    ...context, resetEstimated, kind, durationSeconds: duration,
    startAt: new Date(start).toISOString(), endAt: new Date(end).toISOString(),
    usedPercent, remainingPercent: usedPercent === null ? null : 100 - usedPercent,
  };
}

export function extractHeaderQuota(raw:JsonObject):QuotaPoint[]{
  const authIndex=text(raw.auth_index ?? raw.authIndex),timestamp=text(raw.timestamp);
  const observed=timestamp?Date.parse(timestamp):NaN;
  if(!authIndex||!Number.isFinite(observed))return [];
  const headers=new Map(Object.entries(object(raw.response_headers)).map(([key,value])=>[key.toLowerCase(),Array.isArray(value)?value[0]:value]));
  const read=(name:string)=>headers.get(`x-codex-${name}`);
  const points:QuotaPoint[]=[];
  for(const windowName of ["primary","secondary"]){
    const minutes=number(read(`${windowName}-window-minutes`)),used=number(read(`${windowName}-used-percent`));
    if(minutes===null||minutes<=0||used===null||used<0||used>100)continue;
    const reset=number(read(`${windowName}-reset-at`)),after=number(read(`${windowName}-reset-after-seconds`));
    if((reset===null||reset<=0)&&(after===null||after<0))continue;
    const point=extractWindow({limit_window_seconds:minutes*60,used_percent:used,reset_at:reset!==null&&reset>0?reset:undefined,reset_after_seconds:after},{
      source:"response-header",observedAt:new Date(observed).toISOString(),intervalMs:600000,
      authIndex,accountName:text(raw.source)??authIndex,planType:text(read("plan-type")),scope:"main",scopeLabel:"Codex",
    });
    if(point)points.push(point);
  }
  return points;
}
