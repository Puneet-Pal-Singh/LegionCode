// Budget the serialized payload, including escapes. The call ID on the enclosing
// part still identifies the full result in the original, authorized transcript.
const encoder = new TextEncoder();
const omitted = "[omitted from excerpt]";
const identity =
  /^(?:status|code|exitCode|ok|success|partial|hasMore|truncated|.*(?:cursor|offset|continuation|Id|path))$/iu;
const diagnostic = /^(?:error|failure|cause|message|reason|stderr)$/iu;

function size(value: unknown): number {
  return encoder.encode(JSON.stringify(value)).length;
}

function excerptText(text: string, budget: number): string {
  const marker = "\n[...excerpt, full text in transcript...]\n";
  let low = 0;
  let high = Math.min(text.length, budget);
  let result = omitted;
  while (low <= high) {
    const length = Math.floor((low + high) / 2);
    const left = Math.ceil(length / 2);
    const right = text.length - Math.floor(length / 2);
    const head = text.slice(0, left).replace(/[\uD800-\uDBFF]$/u, "");
    const tail = text.slice(right).replace(/^[\uDC00-\uDFFF]/u, "");
    const candidate = head + marker + tail;
    if (size(candidate) <= budget) {
      result = candidate;
      low = length + 1;
    } else high = length - 1;
  }
  return result;
}

function priority(key: string): number {
  return identity.test(key) ? 0 : diagnostic.test(key) ? 1 : 2;
}

function excerpt(value: unknown, budget: number, depth: number): unknown {
  if (size(value) <= budget) return value;
  if (typeof value === "string") return excerptText(value, budget);
  if (depth >= 6 || budget < 128 || !value || typeof value !== "object")
    return omitted;
  if (Array.isArray(value)) {
    const count = Math.min(
      value.length,
      6,
      Math.max(1, Math.floor(budget / 256)),
    );
    const allowance = Math.floor((budget - 64) / count);
    const front = Math.ceil(count / 2);
    const examples = [
      ...value.slice(0, front),
      ...value.slice(value.length - (count - front)),
    ].map((item) => excerpt(item, allowance, depth + 1));
    if (count < value.length)
      examples.splice(
        front,
        0,
        `[... ${value.length - count} items omitted ...]`,
      );
    return examples;
  }

  const entries = Object.entries(value);
  entries.sort(([a], [b]) => priority(a) - priority(b));
  const fields: [string, unknown][] = [];
  let remaining = budget - 64;
  for (const [key, item] of entries) {
    const overhead = size(key) + 2;
    if (remaining < 32) break;
    if (remaining - overhead < 32) continue;
    // Never manufacture a plausible but unusable partial continuation or ID.
    if (identity.test(key) && size(item) > remaining - overhead) continue;
    const otherFields = Math.min(4, entries.length - fields.length);
    const allowance = Math.max(64, Math.floor(remaining / otherFields));
    const limit = identity.test(key)
      ? remaining
      : Math.min(remaining, allowance);
    const part = excerpt(
      item,
      Math.min(remaining - overhead, limit),
      depth + 1,
    );
    remaining -= overhead + size(part);
    fields.push([key, part]);
  }
  const missing = entries.length - fields.length;
  if (missing) fields.push(["_omittedFields", missing]);
  return Object.fromEntries(fields);
}

export function excerptToolResult(
  result: unknown,
  textLimit: number,
  batchSize: number,
): unknown {
  const budget = Math.min(
    textLimit * 4,
    Math.floor((textLimit * 16) / batchSize),
  );
  // Keep a recognizable omission marker even for an exceptionally wide batch.
  return excerpt(result, Math.max(32, budget), 0);
}
