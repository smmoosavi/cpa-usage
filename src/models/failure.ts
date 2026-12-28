import type { QuotaResponse } from "./quota";

function parse(value: any) {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return null; }
}

// Keep structured error codes only. Provider messages can contain credentials.
export function failure(status: unknown, body: unknown) {
  const statusCode = Number(status);
  if (!Number.isInteger(statusCode) || statusCode < 400 || statusCode > 599) return;
  const error = parse(body)?.error;
  const code = error?.code ?? error?.type;
  return { statusCode, errorCode: typeof code === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(code) ? code : null };
}

export function quotaFailure(response: QuotaResponse) {
  const envelope = parse(response.raw);
  return failure(response.statusCode, envelope) ?? failure(envelope?.status_code, envelope?.body);
}
