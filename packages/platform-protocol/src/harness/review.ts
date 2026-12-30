type Reviewer = "codex" | "opencode" | "claude";
export type ReviewRequest = { kind: Reviewer; query: string[] };
export const reviewWords = (text: string) => text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

// Only take recipients from the reviewer list, never the implementation
// clause or the object of "review".
function reviewerList(clause: string) {
  const command = clause.replace(/^(?:(?:then|please|also)\s+)+/, "")
    .replace(/^(?:get|request|obtain) (?:an? )?(?:(?:independent|parallel|code|read-only) )*(?:reviews?|feedback) (?:from|by) /, "review from ")
    .replace(/^(?:ask|have)\s+(?:it|them|the agent)\s+(?:to\s+)?(?:do\s+(?:a\s+)?)?review\s+/, "review ")
    .replace(/(?:,? (?:in parallel|independently|read-only))+$/, "")
    .replace(/ (?:to )?(?:independently|in parallel) review\b/, " to review")
    .replace(/\breview(?: (?:it|this|these|the|my|our))?(?: (?:(?:saved|same|resulting) )?(?:code|diff|patch|pr|changes?))?(?= (?:with|using|by|from) |$)/, "review");
  return command.match(/^review (?:with|using|by|from) (.+)$/)?.[1]
    ?? command.match(/^(?:ask|have|use|let) (.+?) (?:(?:to|for) )?(?:a )?(?:read-only )?review$/)?.[1];
}

function reviewer(text: string): ReviewRequest | undefined {
  const target = text.trim().replace(/\bopen\s+code\b/g, "opencode")
    .replace(/^claude code\b/, "claude")
    .replace(/^(deepseek\b.*)\s+(?:from|via|on)\s+opencode$/, "opencode $1");
  if (target === "luna" || /^gpt[ -]\d+(?:\.\d+)? luna$/.test(target))
    return { kind: "codex", query: reviewWords(target) };
  if (/^deepseek(?: |$)/.test(target)) return { kind: "opencode", query: reviewWords(target) };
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
  const draft = input
    .normalize("NFKC").replace(/\r\n?/g, "\n").toLowerCase();
  // Do this before splitting sentences. A quoted or conditional assignment
  // on a later line must never escape the context that qualified it.
  if (/[\p{Cf}"“”‘\x60?]|(?:^|\s)'|^\s*(?:>|~~~)|^ {4}/mu.test(draft) ||
      /\b(?:examples?|sample|hypothetically|browser annotation|pretend|suppose|imagine|quote[ds]?|prompt|unless|if|provided|assuming|when|once|until|maybe|perhaps|would|could|might|should|instead|e\.g)\b/.test(draft) ||
      /\b(?:do\s+not|not|never|don['’]t|cannot|can['’]t|avoid|without|skip|cancel|stop|disable|refrain|revoke|withdraw|disregard|hold\s+off|wait|scratch\s+that|forget\s+that|ignore\s+that|on\s+second\s+thought|rescind|cancelled|revoked|decline|postpone|delay|stand\s+down|keep\s+(?:it|this|the patch)\s+(?:local|private)|never\s*mind|only if)\b/.test(draft) ||
      /\bno(?:[.!]|\s*$)|\bno\s+(?:(?:more|the|any|other|external|parallel|independent|further|code|additional|automated) +)*(?:requests?|sharing|delegation|reviews?|reviewers?|codex|claude|luna|open\s*code|deepseek|subagents?)\b/.test(draft))
    return [];

  const requests: ReviewRequest[] = [];
  const assignments = draft.replace(/\b(then|ask|have|and|with|using|by|from|to) *\n+(?=[a-z])/g, "$1 ")
    .replace(/\n+(?=(?:and |to review|in parallel|independently))/g, " ");
  for (const sentence of assignments.split(/[.!;]+(?=\s|$)|\n/)) {
    const line = sentence.trim().replace(/\s+/g, " ")
      .replace(/^after (?:building|implementing|creating|writing|updating|fixing) [^,]+, /, "");
    if (/["“”‘\x60]|(?:^|\s)'|\?|\b(?:never|not|no|don['’]t|without|instead|unless|if|maybe|when|would|could|might|should|prompt)\b/.test(line)) continue;
    if (!/^(?:(?:please|then|also) )*(?:build|implement|fix|update|write|create|ask|have|use|let|review|get|request|obtain) /.test(line)) continue;
    // In "use Codex to implement then Claude and OpenCode to review",
    // the second clause inherits the verb, never the implementation target.
    const coordinated = line.replace(
      /^((?:(?:please|then|also) )*(?:(?:use|ask|have|let) (?:codex|claude(?: code)?|opencode|byok)(?: [a-z0-9._/-]+){0,5} (?:to )?)?(?:build|implement|fix|update|write|create)\b[^,]*?),? then (?=(?:claude|open ?code|codex|luna|deepseek)\b.*? (?:to )?(?:independently )?review\b)/,
      "$1 then ask ",
    );
    for (const clause of coordinated.split(/(?:, ?(?:and )?| (?:and|then) )(?=(?:(?:then|please|also) )*(?:ask|have|review|use|let|get|request|obtain) )/)) {
      const list = reviewerList(clause);
      if (!list) {
        if (/\b(?:review\w*|feedback)\b/.test(clause) && /\b(?:codex|claude|luna|open\s*code|deepseek)\b/.test(clause)) return [];
        continue;
      }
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
