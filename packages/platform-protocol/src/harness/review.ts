type Reviewer = "codex" | "opencode" | "claude";
export type ReviewRequest = { kind: Reviewer; query: string[] };
export const reviewWords = (text: string) => text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

// Read only an explicit instruction in the user's draft. In particular, never
// route from browser annotations, attachments, a quoted example or a reply.
export function requestedReviews(input: string): ReviewRequest[] {
  const draft = input.split(/\n\nBrowser annotation\n/, 1)[0]!
    .replace(/\x60\x60\x60[\s\S]*?(?:\x60\x60\x60|$)/g, "\n")
    .replace(/^(?:[ \t]*>|[ \t]{4}).*$/gm, "");
  // Splitting on "and ask" before checking the surrounding sentence can
  // turn a conditional request or an explicit prohibition into consent.
  const sentences = draft.split(/(?<=[.!?;])\s+|\n/).map(line => line.trim().toLowerCase());
  if (sentences.some(line =>
    /\b(?:never|not|don['’]t|avoid|without|skip|cancel)\s+(?:delegate|share|send|(?:ask|have|use|start|launch|run)\s+(?:the\s+)?(?:codex|open\s*code|claude|deepseek|reviewers?|subagents?|reviews?)|(?:the\s+)?reviews?|codex|open\s*code|claude)\b/.test(line)))
    return [];
  const clauses = sentences.filter(line =>
    /\breview\b/.test(line) && /\b(?:codex|open\s*code|claude)\b/.test(line) &&
    !/[?"\x60]|\b(?:if|example|instead|maybe|unless|no|never|not|don['’]t|without|avoid)\b/.test(line))
    .flatMap(line => line.split(/(?:,\s*|\s+(?:and|then)\s+)(?=(?:then\s+)?(?:ask|have|review with|use)\s+)/))
    .map(line => line.replace(/^(?:ask|have)\s+(?:it|them|the agent)\s+(?:to\s+)?(?:do\s+(?:a\s+)?)?review\s+/, "review "))
    .filter(line => /\breview\b/.test(line) &&
      /^(?:(?:then|please|also)\s+)*(?:(?:ask|have|use|let)\s+(?:codex|open\s*code|claude|deepseek)\b|review\s+(?:with|using|by|from)\s+)/.test(line));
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
        !/^(?:using|with|and|on|to|for|the|a|model|independently|in|parallel|this|change|changes|read|only|as|subagents?|reviewers?|patch|it)$/.test(word));
      requests.push({ kind, query });
    }
  }
  return requests;
}

export function matchesReviewRequest(request: ReviewRequest, modelId: string, name = "") {
  const tokens = reviewWords(modelId + " " + name);
  return request.query.every(word => tokens.includes(word));
}
