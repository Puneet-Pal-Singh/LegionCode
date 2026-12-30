type Reviewer = "codex" | "opencode" | "claude";
export type ReviewRequest = { kind: Reviewer; query: string[] };
export const reviewWords = (text: string) => text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

// Only take recipients from the reviewer list, never the implementation
// clause or the object of "review".
function reviewerList(clause: string) {
  const command = clause.replace(/^(?:(?:then|please|also)\s+)+/, "")
    .replace(/^(?:ask|have)\s+(?:it|them|the agent)\s+(?:to\s+)?(?:do\s+(?:a\s+)?)?review\s+/, "review ")
    .replace(/(?:,? (?:in parallel|independently|read-only))+$/, "")
    .replace(/ (?:to )?(?:independently|in parallel) review\b/, " to review")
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
  // A restriction on implementation ("No backend") is not a refusal
  // to run a separately requested review. Explicit revocations apply globally.
  if (/\b(?:examples?|sample|e\.g|pretend|hypothetically|suppose|imagine)\b/.test(draft) ||
      /\b(?:never|not|no|don['’]t|cannot|can['’]t|avoid|without|skip|cancel|stop|disable|refrain)\b[^.!;\n]*\b(?:share|send|delegate|use|ask|have|invoke|reviewers?|codex|claude|open\s*code|deepseek|subagents?)\b/.test(draft) ||
      /\b(?:no|skip|cancel|stop|avoid|without|never|don['’]t|not) (?:the |any |parallel )?reviews?\b/.test(draft)) return [];

  const requests: ReviewRequest[] = [];
  for (const sentence of draft.split(/[.!;]+(?=\s|$)|\n/)) {
    const line = sentence.trim().replace(/\s+/g, " ");
    if (/["“”‘\x60]|(?:^|\s)'|\?|\b(?:never|not|no|don['’]t|without|instead|unless|if|maybe|when|would|could|might|should|prompt)\b/.test(line)) continue;
    if (!/^(?:(?:please|then|also) )*(?:build|implement|fix|update|write|create|ask|have|use|let|review) /.test(line)) continue;
    // In "use Codex to implement then Claude and OpenCode to review",
    // the second clause inherits the verb, never the implementation target.
    const coordinated = line.replace(
      /^((?:(?:please|then|also) )*(?:(?:use|ask|have|let) (?:codex|claude(?: code)?|opencode|byok)(?: [a-z0-9._/-]+){0,5} (?:to )?)?(?:build|implement|fix|update|write|create)\b[^,]*?),? then (?=(?:claude|open ?code|codex)\b.+? (?:to )?(?:independently )?review\b)/,
      "$1 then ask ",
    );
    for (const clause of coordinated.split(/(?:, ?(?:and )?| (?:and|then) )(?=(?:(?:then|please|also) )*(?:ask|have|review|use|let) )/)) {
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
  // Zen inventory IDs are bare, device picker IDs include the provider prefix.
  const localId = kind === "opencode" ? modelId.replace(/^opencode\//, "") : modelId;
  const free = kind === "opencode" && /^[a-z0-9][a-z0-9._-]*-free$/.test(localId);
  if (!query.length) return kind !== "opencode" || free;
  const requested = query.join(" ");
  const id = reviewWords(modelId).join(" ");
  if (kind !== "opencode" && requested === id) return true;
  // A family nickname must resolve to exactly one visible model in the picker.
  if (kind === "codex" && query.length === 1 && /^[a-z]+$/.test(requested))
    return /^gpt [0-9 ]+ [a-z]+$/.test(id) && id.endsWith(" " + requested);
  if (kind === "opencode") {
    if (!free) return false;
    const zen = reviewWords(localId).join(" ");
    if (requested === "deepseek" || requested === "deepseek free") return zen.startsWith("deepseek ");
    return requested === zen || requested === "opencode " + zen;
  }
  return id === kind + " " + requested;
}

// A read-only lead cannot produce a patch. Require the user to identify the
// preceding saved change before admitting any additional recipients.
export function requestsPreviousPatchReview(prompt: string) {
  return /^(?:please +)?review (?:the +)?(?:previous|prior|last|saved) (?:patch|changes|diff)(?:[.,!]| +(?:and|then) +)/i.test(prompt.trim()) &&
    requestedReviews(prompt).length > 0;
}
