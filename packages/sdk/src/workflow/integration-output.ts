const sensitive = /password|secret|token|authorization|cookie|api[-_]?key|private[-_]?key|credentials?|headers/i;
// Also suitable as a JSON replacer/reviver. Apply before recording MCP output
// and again when reading older results, including truncated text.
export function redactIntegrationValue(key: string, value: unknown): unknown {
  if (sensitive.test(key)) return "[redacted]";
  if (typeof value !== "string") return value;
  return value.replace(/\b(?:gh[pousr]_|github_pat_|sk-)[a-z\d_-]+/gi, "[redacted]")
    .replace(/\b(?:Bearer|Basic)\s+[^\s",]+/gi, "[redacted]")
    .replace(/(https?:\/\/)[^/\s]+@/gi, "$1[redacted]@")
    .replace(/((?:password|secret|token|authorization|cookie|api[-_]?key)["']?\s*[:=]\s*)[^\n]+/gi, "$1[redacted]");
}
