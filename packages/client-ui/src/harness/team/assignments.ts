import type { HarnessTeamTarget } from "@legioncode/sdk";
import { harnessLabels } from "../HarnessConnectionSetup.js";

export interface TeamModel extends HarnessTeamTarget {
  account: string;
  model: string;
}

export function routeKey(target: HarnessTeamTarget) {
  return JSON.stringify([target.harness, target.instanceId, target.connectionId, target.modelId]);
}

export function captureTarget({ harness, instanceId, connectionId, modelId, label }: TeamModel): HarnessTeamTarget {
  return { harness, instanceId, connectionId, modelId, label };
}

// Suggestions never authorize a call. Keep pasted examples and quoted replies inert.
function instruction(text: string) {
  return text.slice(0, 8_000)
    .replace(/^ *>.*$/gm, " ")
    .replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)|\x60[^\x60\n]*(?:\x60|$)|"[^"\n]*"|“[^”]*”|‘[^’]*’|(?:^|\s)'[^'\n]*'/gu, " ")
    .toLowerCase();
}

const explicit = /(?:^|\s)@(codex|claude|gemini|opencode|antigravity|opus|sonnet|astra|neon)(?=\s|[,.!?]|$)/iu;
export function suggestsTeam(text: string) {
  const value = instruction(text);
  return explicit.test(value) || /\b(?:ask|have|get|use|let|delegate to)\b[^.!?\n]{1,140}\b(?:review|audit|critique|double.check|check|verify)\b/u.test(value) ||
    /\b(?:review|audit|critique|verify)\s+(?:it\s+)?(?:with|by|using)\s+\S/u.test(value);
}

const name = /@?[\p{L}\p{N}][\p{L}\p{N}_.:/-]*/gu;
const ignore = new Set(["and","with","for","then","to","the","on","it","in","a","an","my","by","ask","have","get","use","let","also","please","review","build","code","check","this","that","using","from","run","implement","as","agent","agents","reviewers","of","draft","verify","audit","critique","after"]);

export function suggestAssignments(text: string, models: readonly TeamModel[]) {
  const value = instruction(text);
  const build = /\b(?:build|implement|write|edit|fix|apply|refactor)\b/u.test(value);
  const namedLead = value.match(/(?:^|\s)@?([\p{L}\p{N}._:/-]+)\s+(?:to\s+)?(?:build|implement|fix|edit|write)\s+it\b/u)?.[1];
  const builder = namedLead && !ignore.has(namedLead) ? namedLead
    : value.match(/\b(?:build|implement|fix|edit|write)\s+(?:it\s+)?(?:on|with|using)\s+@?([\p{L}\p{N}._:/-]+)/u)?.[1];
  const ask = value.match(/\b(?:ask|have|get|let|delegate to|review (?:it )?(?:with|by|using))\s+([^!?\n]{1,150})/u);
  const requested = ask?.[1]?.split(/\b(?:to )?(?:review|check|verify|audit|critique|build|implement)\b/u)[0];
  const tokens = (requested ?? value).match(name) ?? [];
  const reviewers: TeamModel[] = [];
  const unresolved: string[] = [];
  const seen = new Set<string>();
  for (const raw of tokens) {
    const token = raw.replace(/^@|[.:]+$/gu, "");
    if (token === builder || token.length < 2 || ignore.has(token) || seen.has(token)) continue;
    seen.add(token);
    const exact = models.filter(model => [model.modelId, model.model, model.account, model.account.split(" · ")[0] ?? ""].some(label => label.toLowerCase() === token));
    const matches = exact.length ? exact : models.filter(model =>
      [model.harness, model.model, model.modelId, harnessLabels[model.harness]].some(label =>
        label.toLowerCase().split(/[^a-z0-9]+/u).includes(token)));
    const candidate = matches[0];
    if (matches.length === 1 && candidate) {
      if (!reviewers.some(other => routeKey(other) === routeKey(candidate))) reviewers.push(candidate);
    } else if (requested || raw.startsWith("@") || matches.length) unresolved.push(token);
    if (seen.size >= 12) break;
  }
  return { build, builder, reviewers: reviewers.slice(0, 4), unresolved, overflow: reviewers.length > 4 };
}
