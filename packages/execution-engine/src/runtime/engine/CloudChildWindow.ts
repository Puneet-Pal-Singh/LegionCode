import { sanitizeRuntimeEventText } from "../events/RuntimeEventSanitizer.js";

const MAX_BYTES = 8192;
const encoder = new TextEncoder();

// The gateway carries plugin output as text. Only accept fields from the
// first line, and never forward the plugin's original continuation footer.
const headerPattern = /^\[read_file\] path=(.+) offset=(\d+) limit=(\d+) returnedLines=(\d+) totalLines=(\d+) truncated=(true|false)(?: nextOffset=(\d+))?(?: nextByteColumn=(\d+))?$/;

export function childReadWindow(content: string, input: Record<string, unknown>): string | undefined {
  if (content === "[BINARY_FILE_DETECTED]") return content;
  const [header, ...body] = content.split("\n");
  const fields = headerPattern.exec(header ?? "");
  if (!fields) return;
  const [, path, start, size, count, total, partial, next, column] = fields;
  const offset = Number(start);
  const limit = Number(size);
  const returned = Number(count);
  const totalLines = Number(total);
  const nextColumn = Number(column ?? 0);
  const end = offset + returned - Number(nextColumn > 0);
  const more = end < totalLines;
  if (![offset, limit, returned, totalLines, nextColumn].every(Number.isSafeInteger) ||
      offset !== (input.offset ?? 0) || limit < 1 || limit > 1000 || returned > limit ||
      returned > body.length || (returned && offset + returned > totalLines) ||
      (more && !returned) || more !== (partial === "true") ||
      (more ? Number(next) !== end : next !== undefined) ||
      (nextColumn && (!more || nextColumn > 4194304 ||
        (returned === 1 && nextColumn <= Number(input.byteColumn ?? 0))))) return;

  const prefix = `[read_file] path=${sanitizeRuntimeEventText(path!)} offset=${offset} limit=${limit}`;
  const rows: string[] = [];
  let bytes = 0;
  let summary = "";
  for (let index = 0; index <= returned; index++) {
    if (index > 0) {
      const row = body[index - 1]!;
      if (!row.startsWith(`${offset + index}: `)) return;
      const safe = sanitizeRuntimeEventText(row);
      const length = encoder.encode(safe).length + 1;
      // A dense set of short assignments can expand during redaction.
      const delivered = length > MAX_BYTES - 512 && safe !== row ? `${offset + index}: [REDACTED]` : safe;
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
