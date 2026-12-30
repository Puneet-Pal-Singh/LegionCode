type Reviewer = "codex" | "opencode" | "claude";
export type ReviewRequest = { kind: Reviewer; query: string[] };
export const reviewWords = (text: string) => text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

// Read only an explicit instruction in the user's draft. In particular, never
// route from browser annotations, attachments, a quoted example or a reply.
export function requestedReviews(input: string): ReviewRequest[] {
  const clauses = input.split(/\n\nBrowser annotation\n/, 1)[0]!.replace(/\x60\x60\x60[\s\S]*?(?:\x60\x60\x60|$)/g, "")
    .split(/(?<=[.!?;])\s+|\n|,?\s+(?:and|then)\s+(?=(?:ask|have|review with|use)\s+)/i).map(line => line.trim().toLowerCase())
    .filter(line => /\breview\b/.test(line) && /\b(?:codex|open\s*code|claude)\b/.test(line) &&
      /^(?:(?:then|please|also)\s+)*(?:(?:ask|have|use|let)\s+(?:codex|open\s*code|claude|deepseek)\b|review\s+(?:with|using|by|from)\s+)/.test(line));
  if (!clauses.length || clauses.some(line =>
    /[?"\x60]|\b(?:if|example|instead|maybe|unless|no|never|not|don['’]t|without|avoid)\b/.test(line))) return [];
  const requests: ReviewRequest[] = [];
  for (const clause of clauses) {
    const parts = clause.replace(/\bopen\s+code\b/g, "opencode").replace(/\bclaude code\b/g, "claude")
      .replace(/\bopencode\s+(?:using\s+)?opencode\//g, "opencode ")
      .replace(/\b(deepseek[\w. -]*?)\s+(?:from|via|on) opencode\b/g, "opencode $1")
      .split(/\b(codex|opencode|claude)\b(?!-)/);
    for (let i = 1; i < parts.length; i += 2) {
      const kind = parts[i];
      if (kind !== "codex" && kind !== "opencode" && kind !== "claude") continue;
      const model = (parts[i + 1] ?? "").split(/\breview\b/)[0] ?? "";
      const query = reviewWords(model).filter(word =>
        !/^(?:using|with|and|on|to|for|the|a|model|independently|in|parallel|this|change|changes|read|only)$/.test(word));
      requests.push({ kind, query });
    }
  }
  return requests;
}

export function matchesReviewRequest(request: ReviewRequest, modelId: string, name = "") {
  const tokens = reviewWords(modelId + " " + name);
  return request.query.every(word => tokens.includes(word));
}
