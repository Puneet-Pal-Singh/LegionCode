import type { ModelPickerHarness } from "@legioncode/client-ui";
import { deviceChatSelection, ModelIdSchema, type HarnessNextSelection } from "@repo/platform-protocol";
import { useMemo, useState } from "react";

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

function matchTargets(clause: string, agents: readonly ModelPickerHarness[]) {
  const parts = clause.toLowerCase().replace(/\bopen\s+code\b/g, "opencode")
    .replace(/\b(deepseek[\w. -]*?)\s+(?:from|via|on) opencode\b/g, "opencode $1")
    .split(/\b(codex|opencode)\b/);
  return kinds.flatMap(kind => {
    const index = parts.indexOf(kind);
    if (index < 1) return [];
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
    return [{ kind, options, exact: exact?.id, preferred: exact?.id ?? (options.length === 1 ? options[0]?.id : undefined) }];
  });
}

export function useDevicePatchReview(input: string, agents: readonly ModelPickerHarness[] | undefined, scope: string) {
  const clause = reviewClause(input);
  const matches = useMemo(() => clause ? matchTargets(clause, agents ?? []) : [], [agents, clause]);
  const [draft, setDraft] = useState<{ scope: { scope: string }; choices: Record<string, string>; approval?: string; skip?: boolean }>();
  // A new visit to the same text does not revive a previous choice.
  const visit = useMemo(() => ({ scope }), [scope]);
  const current = draft?.scope === visit ? draft : undefined;
  const choices = current?.choices ?? {};
  const targets: HarnessNextSelection[] = [];
  for (const { kind, preferred, options } of matches) {
    const selected = choices[kind] ?? preferred;
    if (selected && options.some(item => item.id === selected)) targets.push(deviceChatSelection(kind, selected));
  }
  const ready = matches.length > 0 && matches.length === targets.length;
  const approval = JSON.stringify([input, targets]);
  const explicit = /^(?:then |please )?(?:ask|have|use|let) (?:codex|open\s*code)\b/i.test(clause.trim()) &&
    /\b(?:to |for )?(?:independently )?review\b/i.test(clause) &&
    !/[?"`]|\b(?:if|example|instead|maybe|unless)\b/i.test(clause) &&
    matches.every(item => item.exact && item.exact === (choices[item.kind] ?? item.preferred));
  const approved = ready && !current?.skip && (explicit || current?.approval === approval);
  const skipped = current?.skip;
  return {
    targets: approved ? targets : undefined,
    panel: approved ? <div role="status" className="flex items-center gap-2 py-1 text-xs">
      <span>Read-only review of the saved patch · {targets.map(item => item.modelId.replace(/^opencode\//, "")).join(" + ")}</span>
      <button type="button" className="hover:underline" onClick={() => setDraft({ scope: visit, choices, skip: true })}>Skip</button>
    </div> : matches.length ? <section aria-label="Review sharing" className="flex flex-wrap items-center gap-2 py-2 text-xs">
      <span>Send will run the build only. Add a read-only review of the saved patch?</span>
      {matches.map(({ kind, options, preferred }) => <label key={kind}>
        {kind === "codex" ? "Codex" : "OpenCode"}{" "}
        {options.length ? <select className="max-w-64 bg-transparent" value={choices[kind] ?? preferred ?? ""}
          onChange={e => setDraft({ scope: visit, choices: { ...choices, [kind]: e.target.value } })}>
          <option value="">Choose model</option>
          {options.map(model => <option key={model.id} value={model.id}>{model.id}</option>)}
        </select> : "· No matching model available"}
      </label>)}
      <button type="button" disabled={!ready}
        className="rounded-md border border-white/15 px-2 py-1 disabled:opacity-50"
        onClick={() => setDraft({ scope: visit, choices, approval })}>Add reviews</button>
      <button type="button" aria-pressed={!!skipped}
        onClick={() => setDraft({ scope: visit, choices, skip: true })}>{skipped ? "Reviews skipped" : "Skip reviews"}</button>
    </section> : null,
  };
}
