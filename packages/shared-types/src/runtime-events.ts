import { z } from "zod";
import { JsonValueSchema, type JsonValue } from "./json.js";

export const INTERNAL_RUNTIME_EVENT_SIGNATURE_HEADER =
  "X-LegionCode-Runtime-Event-Signature";
export const INTERNAL_RUNTIME_EVENT_TIMESTAMP_HEADER =
  "X-LegionCode-Runtime-Event-Timestamp";

export const RUNTIME_EVENT_SIGNATURE_VERSION = "v1";

export const RuntimeEventSourceSchema = z.enum(["secure-agent-api"]);

export const RuntimeEventTypeSchema = z
  .string()
  .trim()
  .min(3)
  .max(120)
  .regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/);

export const RuntimeEventIdempotencyKeySchema = z
  .string()
  .trim()
  .min(8)
  .max(200);

export const InternalRuntimeEventRequestSchema = z
  .object({
    source: RuntimeEventSourceSchema,
    eventType: RuntimeEventTypeSchema,
    idempotencyKey: RuntimeEventIdempotencyKeySchema,
    payloadSchemaVersion: z.number().int().min(1).max(100),
    payload: JsonValueSchema,
  })
  .strict();

export type RuntimeEventSource = z.infer<typeof RuntimeEventSourceSchema>;
export type InternalRuntimeEventRequest = z.infer<
  typeof InternalRuntimeEventRequestSchema
>;

export interface SignedRuntimeEventHeaders {
  signature: string;
  timestamp: string;
}

export interface InternalRuntimeEventEnvelope {
  source: RuntimeEventSource;
  eventType: string;
  idempotencyKey: string;
  payloadSchemaVersion: number;
  payload: JsonValue;
}

/** Scrub complete command text before display clipping or log chunking. */
export function redactStructuredCommandOutput(text: string): string {
  const field = /"(?:password|cookie|set-cookie)"|cookie/giu;
  const parts: string[] = [];
  let copied = 0;
  for (let match = field.exec(text); match; match = field.exec(text)) {
    const json = match[0].startsWith('"');
    const space = json ? /\s/ : /[ \t]/;
    let start = field.lastIndex;
    while (start < text.length && space.test(text[start]!)) start++;
    if (text[start] !== ":") continue;
    start++;
    if (json) {
      while (start < text.length && /\s/.test(text[start]!)) start++;
      parts.push(text.slice(copied, start), '"[REDACTED]"');
      copied = jsonValueEnd(text, start);
    } else {
      const inString = insideCommandString(text, copied, match.index);
      // Omit the colon inside JSON so downstream assignment redaction
      // cannot treat the closing quote as part of an unquoted value.
      parts.push(text.slice(copied, inString ? start - 1 : start), " [REDACTED]");
      copied = start;
      while (copied < text.length && text[copied] !== "\r" && text[copied] !== "\n") {
        const char = text[copied++];
        if (inString && char === '"') {
          // A quote opening a plain cookie value is not a JSON terminator.
          let next = copied;
          while (next < text.length && /[ \t]/.test(text[next]!)) next++;
          if (next === text.length || /[,\]}\r\n]/.test(text[next]!)) {
            parts.push('"');
            break;
          }
        }
        if (inString && char === "\\" && copied < text.length) copied++;
      }
    }
    field.lastIndex = copied;
  }
  return parts.length ? parts.join("") + text.slice(copied) : text;
}

// Each replacement ends outside a string. Scan only the untouched range
// before this header, so repeated headers cost linear time.
function insideCommandString(text: string, from: number, end: number): boolean {
  let quoted = false;
  for (let i = from; i < end; i++) {
    if (text[i] === "\r" || text[i] === "\n") quoted = false;
    else if (quoted && text[i] === "\\") i++;
    else if (text[i] === '"') quoted = !quoted;
  }
  return quoted;
}

// Skip a whole value once, without recursion or parsing the surrounding log.
// If a string or container is cut short, withhold the remaining fragment.
function jsonValueEnd(text: string, start: number): number {
  let depth = 0;
  let quoted = false;
  for (let i = start; i < text.length; i++) {
    const char = text[i]!;
    if (quoted) {
      if (char === "\\") i++;
      else if (char === '"') {
        quoted = false;
        if (depth === 0) return i + 1;
      }
    } else if (char === '"') quoted = true;
    else if (char === "[" || char === "{") depth++;
    else if (char === "]" || char === "}") {
      if (depth === 0) return i;
      depth--;
      if (depth === 0) return i + 1;
    } else if (depth === 0 && /[\s,]/.test(char)) return i;
  }
  return text.length;
}

export function buildRuntimeEventSignatureBase(
  timestamp: string,
  rawBody: string,
): string {
  return `${timestamp}.${rawBody}`;
}

export function formatRuntimeEventSignature(hexDigest: string): string {
  return `${RUNTIME_EVENT_SIGNATURE_VERSION}=${hexDigest}`;
}
