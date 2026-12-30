type Reviewer = "codex" | "opencode" | "claude";
export type ReviewRequest = { kind: Reviewer; query: string[] };
export const reviewWords = (text: string) => text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

// Only take recipients from the reviewer list, never the implementation
// clause or the object of "review".
function reviewerList(clause: string) {
  const command = clause.replace(/^(?:(?:then|please|also)\s+)+/, "")
    .replace(/^(?:ask|have)\s+(?:it|them|the agent)\s+(?:to\s+)?(?:do\s+(?:a\s+)?)?review\s+/, "review ")
    .replace(/\s+(?:in parallel|independently)$/, "")
    .replace(/\breview(?: (?:it|this|these|the|my|our))?(?: (?:code|diff|patch|pr|changes?))?(?= (?:with|using|by|from) |$)/, "review");
  return command.match(/^review (?:with|using|by|from) (.+)$/)?.[1]
    ?? command.match(/^(?:ask|have|use|let) (.+?) (?:(?:to|for) )?(?:a )?(?:read-only )?review$/)?.[1];
}

function reviewer(text: string): ReviewRequest | undefined {
  const target = text.trim().replace(/\bopen\s+code\b/g, "opencode")
    .replace(/^claude code\b/, "claude")
    .replace(/^(deepseek\b.*)\s+(?:from|via|on)\s+opencode$/, "opencode $1");
  const match = /^(codex|opencode|claude)(?:\s+(?:(?:using|with)\s+)?(?:the\s+)?(.+))?$/.exec(target);
  const kind = match?.[1];
  if (kind !== "codex" && kind !== "opencode" && kind !== "claude") return;
  const model = (match?.[2] ?? "").replace(/\s+model$/, "");
  if (model && !/^[a-z0-9][a-z0-9._/ -]*$/.test(model)) return;
  return { kind, query: reviewWords(model) };
}

// Check context before separating coordinated commands. A conditional,
// prohibition or quoted example must never become a standalone instruction.
export function requestedReviews(input: string): ReviewRequest[] {
  const draft = input.split(/\r?\n\r?\nBrowser annotation\r?\n/, 1)[0]!
    .replace(/```[\s\S]*?(?:```|$)/g, "\n")
    .replace(/^(?:[ \t]*>|[ \t]{4}).*$/gm, "").toLowerCase();
  if (/\b(?:never|not|no|don['’]t|cannot|can['’]t|avoid|without|skip|cancel|stop|disable|refrain|instead|unless|if|maybe|when|would|could|might|should|examples?|sample|e\.g|prompt|pretend|hypothetically|suppose|imagine)\b/.test(draft)
      || /["“”‘`]|(?:^|\s)'|\?/.test(draft)) return [];

  const requests: ReviewRequest[] = [];
  for (const sentence of draft.split(/[.!;]+(?=\s|$)|\n/)) {
    const line = sentence.trim().replace(/\s+/g, " ");
    if (!/^(?:(?:please|then|also) )*(?:build|implement|fix|update|write|create|ask|have|use|let|review) /.test(line)) continue;
    for (const clause of line.split(/(?:, ?(?:and )?| (?:and|then) )(?=(?:(?:then|please|also) )*(?:ask|have|review|use|let) )/)) {
      const list = reviewerList(clause);
      if (!list) continue;
      for (const item of list.split(/,\s*(?:and\s+)?|\s+(?:and|&)\s+/)) {
        const request = reviewer(item);
        if (!request) return [];
        requests.push(request);
      }
    }
  }
  return requests;
}

// Admission sees only the model ID. Display labels cannot authorize a route.
export function matchesReviewRequest({ kind, query }: ReviewRequest, modelId: string) {
  const free = kind === "opencode" && /^opencode\/[a-z0-9][a-z0-9._-]*-free$/.test(modelId);
  if (!query.length) return free;
  const requested = query.join(" ");
  const id = reviewWords(modelId).join(" ");
  if (requested === id) return true;
  if (kind === "opencode") {
    if (!modelId.startsWith("opencode/")) return false;
    // The picker must still find exactly one model on exactly one account.
    if (requested === "deepseek free") return free && id.startsWith("opencode deepseek ");
    return requested === id.slice("opencode ".length);
  }
  return id === kind + " " + requested;
}
