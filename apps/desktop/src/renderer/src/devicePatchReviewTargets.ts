import type { ModelPickerHarness } from "@legioncode/client-ui";
import { deviceChatSelection, ModelIdSchema, type HarnessNextSelection } from "@repo/platform-protocol";

type Reviewer = "codex" | "opencode" | "claude";
type Request = { kind: Reviewer; query: string[] };
const words = (text: string) => text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

// Read only an explicit instruction in the user's draft. In particular, never
// route from browser annotations, attachments, a quoted example or a reply.
export function requestedReviews(input: string): Request[] {
  const clauses = input.replace(/\x60\x60\x60[\s\S]*?(?:\x60\x60\x60|$)/g, "")
    .split(/(?<=[.!?;])\s+|\n|,?\s+(?:and|then)\s+(?=(?:ask|have|review with)\s+)/i).map(line => line.trim().toLowerCase())
    .filter(line => /\breview\b/.test(line) && /\b(?:codex|open\s*code|claude)\b/.test(line) &&
      /^(?:(?:then|please)\s+)*(?:(?:ask|have|use|let)\s+(?:codex|open\s*code|claude|deepseek)\b|review\s+(?:with|using|by|from)\s+)/.test(line));
  if (!clauses.length || clauses.some(line =>
    /[?"\x60]|\b(?:if|example|instead|maybe|unless|no|never|not|don['’]t|without|avoid)\b/.test(line))) return [];
  const requests: Request[] = [];
  for (const clause of clauses) {
    const parts = clause.replace(/\bopen\s+code\b/g, "opencode").replace(/\bclaude code\b/g, "claude")
      .replace(/\bopencode\s+(?:using\s+)?opencode\//g, "opencode ")
      .replace(/\b(deepseek[\w. -]*?)\s+(?:from|via|on) opencode\b/g, "opencode $1")
      .split(/\b(codex|opencode|claude)\b(?!-)/);
    for (let i = 1; i < parts.length; i += 2) {
      const kind = parts[i];
      if (kind !== "codex" && kind !== "opencode" && kind !== "claude") continue;
      const model = (parts[i + 1] ?? "").split(/\breview\b/)[0] ?? "";
      const query = words(model).filter(word =>
        !/^(?:using|with|and|on|to|for|the|a|model|independently|in|parallel|this|change|changes|read|only)$/.test(word));
      requests.push({ kind, query });
    }
  }
  return requests;
}

export function resolveReviewers(
  requests: Request[], choices: readonly { selection: HarnessNextSelection; name: string }[],
): HarnessNextSelection[] {
  const result: HarnessNextSelection[] = [];
  for (const { kind, query } of requests) {
    const options = choices.filter(({ selection, name }) => {
      if (selection.harness !== kind) return false;
      const tokens = words(selection.modelId + " " + name);
      return query.every(word => tokens.includes(word));
    });
    const exact = options.filter(({ selection }) =>
      words(selection.modelId.replace(/^opencode\//, "")).join(" ") === query.join(" "));
    const matches = exact.length ? exact : options;
    if (!query.length && (kind !== "opencode" || !matches[0]?.selection.modelId.endsWith("-free")))
      throw new Error("Name the " + kind + " model to use for review.");
    const selected = matches[0]?.selection;
    if (!selected || matches.length !== 1 || result.some(target => target.harness === kind))
      throw new Error("Name one available " + kind + " model for review. No patch was shared.");
    result.push(selected);
  }
  return result;
}

export function devicePatchReviewTargets(
  input: string, agents: readonly ModelPickerHarness[] | undefined,
): HarnessNextSelection[] | undefined {
  const requests = requestedReviews(input);
  if (!requests.length) return;
  if (requests.some(({ kind }) => kind === "claude"))
    throw new Error("Local BYOK builds support Codex and free OpenCode reviewers.");
  const choices = (agents ?? []).flatMap(agent => {
    const kind = agent.id;
    if (!agent.openTerminal || (kind !== "codex" && kind !== "opencode")) return [];
    return (agent.models ?? []).flatMap(model => {
      if (!ModelIdSchema.safeParse(model.id).success ||
          (kind === "opencode" && !/^opencode\/[a-z0-9][a-z0-9._-]*-free$/.test(model.id))) return [];
      return [{ selection: deviceChatSelection(kind, model.id), name: model.name }];
    });
  });
  return resolveReviewers(requests, choices);
}
