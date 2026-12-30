import type { ModelPickerHarness } from "@legioncode/client-ui";
import { deviceChatSelection, ModelIdSchema, type HarnessNextSelection } from "@repo/platform-protocol";

const kinds = ["codex", "opencode"] as const;
const words = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ");

function reviewClause(input: string) {
  // Parse only the user's draft. Never route from a browser annotation, a
  // generated reply, or the saved contents of an attachment.
  const clause = input.split(/(?:[.!?;]\s+|\n)/).find(line =>
    /\breview\b/i.test(line) && /\b(?:codex|open\s*code)\b/i.test(line) &&
    /\b(?:ask|have|use|let|review\s+(?:with|using|by|from))\b/i.test(line));
  return clause && !/\b(?:no|never|not|don't|without)\b/i.test(clause) ? clause : "";
}

export function devicePatchReviewTargets(
  input: string, agents: readonly ModelPickerHarness[] | undefined,
): HarnessNextSelection[] | undefined {
  const clause = reviewClause(input);
  if (!agents || !/^(?:then |please )?(?:ask|have|use|let) (?:codex|open\s*code)\b/i.test(clause.trim()) ||
      /[?"`]|\b(?:if|example|instead|maybe|unless)\b/i.test(clause)) return;
  const parts = clause.toLowerCase().replace(/\bopen\s+code\b/g, "opencode")
    .replace(/\b(deepseek[\w. -]*?)\s+(?:from|via|on) opencode\b/g, "opencode $1")
    .split(/\b(codex|opencode)\b/);
  const result: HarnessNextSelection[] = [];
  for (const kind of kinds) {
    const index = parts.indexOf(kind);
    if (index < 1) continue;
    if (index !== parts.lastIndexOf(kind)) return;
    const agent = agents.find(item => item.id === kind && item.openTerminal);
    const modelText = (parts[index + 1] ?? "").split(/\breview\b/)[0] ?? "";
    const query = words(modelText).filter(word =>
      word && !/^(?:using|with|and|on|to|for|the|a|model|independently|in|parallel|review|this|change|changes|read|only)$/.test(word));
    const options = (agent?.models ?? []).filter(model => {
      if (!ModelIdSchema.safeParse(model.id).success) return false;
      if (kind === "opencode" && !/^opencode\/[\w.-]+-free$/.test(model.id)) return false;
      const tokens = words(model.id + " " + model.name);
      return query.every(word => tokens.includes(word));
    });
    const exact = options.find(model => words(model.id.replace(/^opencode\//, "")).join(" ") === query.join(" "));
    // Only explicit, unambiguous names authorize a patch transfer. Never
    // silently substitute a paid model or send to a subset of the reviewers.
    const selected = exact ?? (query.length && options.length === 1 ? options[0] : undefined);
    if (!selected) return;
    result.push(deviceChatSelection(kind, selected.id));
  }
  return result.length ? result : undefined;
}
