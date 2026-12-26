import { normalize } from "node:path/posix";
import { sanitizeRuntimeEventText } from "../events/RuntimeEventSanitizer.js";
import { isPrivatePlanPath } from "../planner/PlanInspectionPath.js";

const MAX_BYTES = 8192;
const encoder = new TextEncoder();

export function restrictedInspectionPath(value: string) {
  return !value.trim() || value !== value.trim() || isPrivatePlanPath(value) ||
    /^(?:[a-z]:|\/)|[\\\x00-\x1f\x7f]|(?:^|\/)\.\.(?:\/|$)/i.test(value);
}

export function sanitizeChildText(value: string) {
  return value.split("\n").map(redactRow).join("\n");
}

function redactRow(row: string) {
  // Quoted keys and multi-value cookies can escape token-level substitution.
  if (/(?:authorization|cookie|credential|password|secret|token|(?:api|access)[_-]?key)["']?\s*[:=]|:\/\/[^\s/@]+:[^\s/@]+@/i.test(row)) {
    return "[REDACTED]";
  }
  return sanitizeRuntimeEventText(row);
}

// The gateway carries plugin output as text. Only accept fields from the
// first line, and never forward the plugin's original continuation footer.
const headerPattern = /^\[read_file\] path=(.+) offset=(\d+) limit=(\d+) returnedLines=(\d+) totalLines=(\d+) truncated=(true|false)(?: nextOffset=(\d+))?(?: nextByteColumn=(\d+))?$/;

export function childReadWindow(content: string, input: Record<string, unknown>): string | undefined {
  if (content === "[BINARY_FILE_DETECTED]") return content;
  const [header, ...body] = content.split("\n");
  const fields = headerPattern.exec(header ?? "");
  if (!fields || typeof input.path !== "string" || fields[1] !== normalize(input.path)) return;
  const [, path, start, size, count, total, partial, next, column] = fields;
  const offset = Number(start);
  const limit = Number(size);
  const returned = Number(count);
  const totalLines = Number(total);
  const nextColumn = Number(column ?? 0);
  const end = offset + returned - Number(nextColumn > 0);
  const more = end < totalLines;
  if (![offset, limit, returned, totalLines, nextColumn].every(Number.isSafeInteger) ||
      offset !== (input.offset ?? 0) || limit < 1 || limit > Math.min(Number(input.limit ?? 1000), 1000) || returned > limit ||
      returned > body.length || (returned && offset + returned > totalLines) ||
      (more && !returned) || more !== (partial === "true") ||
      (more ? Number(next) !== end : next !== undefined) ||
      (nextColumn && (!more || nextColumn > 4194304 ||
        (returned === 1 && nextColumn <= Number(input.byteColumn ?? 0))))) return;

  const prefix = `[read_file] path=${redactRow(path!)} offset=${offset} limit=${limit}`;
  const rows: string[] = [];
  let bytes = 0;
  let summary = "";
  for (let index = 0; index <= returned; index++) {
    if (index > 0) {
      const row = body[index - 1]!;
      const label = `${offset + index}: `;
      if (!row.startsWith(label)) return;
      const delivered = label + redactRow(row.slice(label.length));
      bytes += encoder.encode(delivered).length + 1;
      rows.push(delivered);
    }
    // A byte continuation only applies if its fragment made this page.
    const resume = index === returned ? nextColumn : 0;
    const nextOffset = offset + index - Number(resume > 0);
    const truncated = nextOffset < totalLines;
    const candidate = [
      prefix, `returnedLines=${index} totalLines=${totalLines} truncated=${truncated}`,
      ...(truncated ? [`nextOffset=${nextOffset}`] : []),
      ...(resume ? [`nextByteColumn=${resume}`] : []),
    ].join(" ");
    if (bytes + encoder.encode(candidate).length > MAX_BYTES) {
      rows.pop();
      break;
    }
    summary = candidate;
  }
  if (!summary || (returned && !rows.length)) return;
  return [summary, ...rows].join("\n");
}

// Cloud list/glob have no usable cursor. Preserve whole public paths and
// explicitly ask for a narrower query when either side limits the result.
export function childPathWindow(content: string, limit: number, metadata: unknown): string {
  const hint = "[Partial result] Narrow the directory or glob pattern.";
  const entries = content.split("\n");
  let partial = typeof metadata === "object" && metadata !== null &&
    (("narrowHint" in metadata && Boolean(metadata.narrowHint)) ||
     ("stdoutTruncated" in metadata && metadata.stdoutTruncated === true));
  if (entries.at(-1) === "[output truncated]") {
    entries.pop();
    partial = true;
  }
  const visible: string[] = [];
  let remaining = MAX_BYTES - encoder.encode(hint).length;
  for (const entry of entries) {
    if (!entry) continue;
    if (entry === "[more files]" || /^\.\.\. and \d+ more files \(Total: \d+\)$/.test(entry) ||
        restrictedInspectionPath(entry)) {
      partial = true;
      continue;
    }
    const safe = redactRow(entry);
    remaining -= encoder.encode(safe).length + 1;
    if (remaining < 0 || visible.length === limit) {
      partial = true;
      break;
    }
    visible.push(safe);
  }
  if (partial) visible.push(hint);
  return visible.join("\n");
}
