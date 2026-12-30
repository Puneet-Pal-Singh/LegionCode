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

// Count only direct instructions in the draft, never text inside the patch.
export function reviewersPerTarget(input: string, targets: number): number {
  const draft = input.split(/\n\nBrowser annotation\n/, 1)[0]!
    .replace(/\x60\x60\x60[\s\S]*?(?:\x60\x60\x60|$)/g, "");
  const counts = draft.split(/(?<=[.!?;])\s+|\n/).flatMap(line => {
    const match = /^(?:please\s+)?(?:use|run|launch|start|with)\s+(one|two|three|four|\d+)\s+(?:parallel\s+)?(?:review\s+)?sub[ -]?agents?\b(.*)$/i.exec(line.trim());
    if (!match || /[?"\x60]|\b(?:if|unless|instead|not|without)\b/i.test(line)) return [];
    const count = ["", "one", "two", "three", "four"].indexOf(match[1]!.toLowerCase());
    const n = count < 0 ? Number(match[1]) : count;
    return [/\b(?:each|per (?:harness|model))\b/i.test(match[2]!) ? n * targets : n];
  });
  if (!counts.length) return 1;
  const total = counts[0]!;
  if (counts.length !== 1 || total < 1 || total > 4 || !targets || total % targets !== 0)
    throw new Error("Choose up to four review subagents, evenly divided between the named harnesses.");
  return total / targets;
}

export function matchesReviewRequest(request: ReviewRequest, modelId: string, name = "") {
  const tokens = reviewWords(modelId + " " + name);
  return request.query.every(word => tokens.includes(word));
}
