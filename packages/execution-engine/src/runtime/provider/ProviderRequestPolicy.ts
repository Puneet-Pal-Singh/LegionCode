/**
 * Provider SDK retries are disabled at the adapter boundary.
 *
 * Coding turns carry a large system prompt and tool schema set. Retrying that
 * payload invisibly multiplies token-per-minute usage and hides attempt
 * identity from the runtime lifecycle. Retry policy belongs to the runtime,
 * where every attempt can be budgeted, cancelled, and audited.
 */
export const PROVIDER_SDK_MAX_RETRIES = 0;

/** Match only explicit permanent failures. A short-lived per-minute
 * quota also uses HTTP 429 and should follow the server's retry window. */
export function classifyProviderRejection(status: number | null, evidence: string) {
  if (status === 401 || status === 403) return "AUTH_FAILED";
  if (status === 413 || /\b(?:payload_too_large|request_too_large|payload too large|request (?:body|entity) too large|request exceeds [\d.]+\s*(?:mb|bytes))\b/iu.test(evidence)) {
    return "PAYLOAD_TOO_LARGE";
  }
  if (status === 402 || /\b(?:insufficient_quota|billing_hard_limit_reached|insufficient credits|credit balance is too low|exceeded your current quota|monthly spending limit)\b/iu.test(evidence)) {
    return "PROVIDER_QUOTA";
  }
  if (/\b(?:context_length_exceeded|context_window_exceeded|context_overflow|maximum context length (?:is|exceeded)|prompt is too long|context window exceeded|input (?:token count )?exceeds (?:the )?(?:context window|maximum number of tokens))\b/iu.test(evidence)) {
    return "context_length_exceeded";
  }
  if (/\b(?:ENETUNREACH|EHOSTUNREACH|ERR_INTERNET_DISCONNECTED|network is unreachable|connection appears to be offline)\b/iu.test(evidence)) {
    return "PROVIDER_OFFLINE";
  }
}

/** Retry-After can be an HTTP date or seconds. Some SDKs retain only
 * the human-readable delay. Never round a fractional hint down. */
export function providerRetryDelay(header: unknown, message = ""): number | null {
  const raw = typeof header === "string" ? header.trim() : header;
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) return Math.ceil(raw * 1000);
  if (typeof raw === "string") {
    if (/^\d+(?:\.\d+)?$/u.test(raw)) return Math.ceil(Number(raw) * 1000);
    const date = Date.parse(raw);
    if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  }
  const match = message.match(/retry\s+(?:after|in)\s+(\d+(?:\.\d+)?)\s*(ms|s(?:econds?)?|m(?:inutes?)?)\b/iu);
  if (!match) return null;
  const unit = match[2]?.toLowerCase();
  const scale = unit === "ms" ? 1 : unit?.startsWith("m") ? 60_000 : 1000;
  return Math.ceil(Number(match[1]) * scale);
}
