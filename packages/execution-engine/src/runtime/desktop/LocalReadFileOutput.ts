import { MAX_TOOL_READ_LINES } from "../tools/CodingToolRegistry.js";

export const MAX_OUTPUT_BYTES = 48 * 1024;
export const MAX_LINE_BYTES = 16384;

export function restartFileRead() {
  return {
    output: "File continuation unavailable or changed. Restart without continuation.",
    metadata: { restart: true, truncated: true, returnedLines: 0 },
  };
}

/** One canonical line-window formatter for both descriptor-backed read adapters. */
export function formatLocalReadFile(input: {
  readonly path: string;
  readonly content: string;
  readonly offset?: number;
  readonly limit?: number;
  readonly byteColumn?: number;
  /** Present when the reader already selected the window. */
  readonly totalLines?: number;
  readonly partial?: boolean;
  readonly reserveBytes?: number;
}) {
  if (input.content.includes("\0"))
    throw new Error("Binary files are unavailable in text reads");
  const lines =
    input.content === ""
      ? []
      : input.content.replace(/\r\n/g, "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  const offset = input.offset ?? 0;
  const limit = input.limit ?? MAX_TOOL_READ_LINES;
  const selected: string[] = [];
  let bytes = input.reserveBytes ?? 0;
  let shortenedLine = false;
  const column = input.byteColumn ?? 0;
  const totalLines = input.totalLines ?? lines.length;
  const window = input.totalLines !== undefined ? lines.slice(0, limit) : lines.slice(offset, offset + limit);
  let nextByteColumn = 0;
  if (column && !window.length) throw new Error("Missing continuation line");
  for (const [i, line] of window.entries()) {
    let encoded = Buffer.from(line);
    if (i === 0 && column && input.totalLines === undefined) {
      if (column >= encoded.length || (encoded[column]! & 0xc0) === 0x80)
        throw new Error("Invalid UTF-8 continuation column");
      encoded = encoded.subarray(column);
    }
    let end = Math.min(MAX_LINE_BYTES, encoded.length);
    while (end < encoded.length && end > 0 && (encoded[end]! & 0xc0) === 0x80) end--;
    const shortened = end < encoded.length || (input.partial && i === window.length - 1);
    const numbered = `${offset + i + 1}: ${encoded.subarray(0, end).toString("utf8")}`;
    const size = Buffer.byteLength(numbered) + 1;
    if (bytes + size > MAX_OUTPUT_BYTES) break;
    bytes += size;
    selected.push(numbered);
    if (shortened) {
      shortenedLine = true;
      nextByteColumn = (i === 0 ? column : 0) + end;
      break;
    }
  }
  const nextOffset = offset + selected.length - Number(shortenedLine);
  const truncated = nextOffset < totalLines;
  const header = `[read_file] path=${input.path} offset=${offset} limit=${limit} returnedLines=${selected.length} totalLines=${totalLines} truncated=${truncated}${truncated ? ` nextOffset=${nextOffset}` : ""}${shortenedLine ? ` nextByteColumn=${nextByteColumn}` : ""}`;
  return {
    output: [header, ...selected].join("\n"),
    metadata: { truncated, shortenedLine, nextOffset, nextByteColumn },
  };
}
