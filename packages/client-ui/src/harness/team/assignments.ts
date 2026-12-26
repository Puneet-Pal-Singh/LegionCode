import type { HarnessTeamTarget } from "@legioncode/sdk";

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
  return text.slice(0, 31_000)
    .replace(/^ *~~~[\s\S]*?(?:^ *~~~.*$|(?![\s\S]))/gmu, " ")
    .replace(/^ *>.*$/gm, " ")
    .replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)|\x60[^\x60\n]*(?:\x60|$)|"[^"\n]*"|“[^”]*”|‘[^’]*’|(?:^|\s)'[^'\n]*'/gu, " ")
    .toLowerCase();
}

// Keep ordinary @file paths in the file picker. A harness qualifier is an
// explicit agent request, even for model ids not known at compile time.
const explicit = /(?:^|[\s,(])@(?:codex|claude|gemini|opencode|antigravity|opus|sonnet|neon|astra|[\p{L}\p{N}_.\/-]+:(?:codex|claude|opencode|antigravity))(?=$|[\s,!?)]|\.(?:\s|$))/u;

export function suggestsTeam(text: string) {
  const value = instruction(text);
  return explicit.test(value) ||
    /\b(?:ask|have|get|use|let|delegate to)\b[^!?\n]{1,180}\b(?:review|audit|critique|double.check|check|verify)\b/u.test(value) ||
    /\b(?:review|audit|critique|verify)\s+(?:it\s+)?(?:with|by|using)\s+\S/u.test(value) ||
    /(?:^|\s)@[\p{L}\p{N}_-]+\s+(?:to\s+)?(?:review|audit|build|verify)\b/u.test(value);
}

const name = /@?[\p{L}\p{N}][\p{L}\p{N}_.:/-]*/gu;
const ignore = new Set(["and","with","for","then","to","the","on","it","in","a","an","my","by","ask","have","get","use","let","also","please","review","build","code","check","this","that","using","from","run","implement","as","agent","agents","reviewers","of","draft","verify","audit","critique","after"]);

export function isReservedName(token: string) {
  return ignore.has(token) || /^(?:codex|claude|gemini|opencode|antigravity|opus|sonnet|fix|edit|write|refactor|apply|delegate|double-check)$/u.test(token);
}

function normalize(token: string) {
  return token.replace(/^@|[.:]+$/gu, "");
}

function matchesName(label: string, token: string) {
  const value = label.toLowerCase();
  return value === token || value.split(/[^\p{L}\p{N}]+/u).includes(token);
}

function splitMention(token: string) {
  const qualifier = token.match(/:(codex|claude|opencode|antigravity)$/u);
  return { alias: qualifier ? token.slice(0, qualifier.index) : token, harness: qualifier?.[1] };
}

export function matchesBuilder(token: string, route: { source: string; modelId: string }) {
  const { alias, harness } = splitMention(token);
  return harness ? route.source.toLowerCase() === harness && matchesName(route.modelId, alias)
    : matchesName(route.source, alias) || matchesName(route.modelId, alias);
}

export function resolveMention(token: string, models: readonly TeamModel[]) {
  const { alias, harness } = splitMention(token);
  const pool = harness ? models.filter(model => model.harness === harness) : models;
  const exact = pool.filter(model => [model.modelId, model.model, model.account, model.account.split(" · ")[0]]
    .some(label => label?.toLowerCase() === alias));
  return exact.length ? exact : pool.filter(model =>
    [model.harness, model.model, model.modelId].some(label => matchesName(label, alias)));
}

function builderName(value: string) {
  const before = value.match(/(?:^|[\s,])(@?[\p{L}\p{N}._:/-]+)\s+(?:to\s+)?(?:build|implement|fix|edit|write|refactor)\b/u)?.[1];
  const after = value.match(/\b(?:build|implement|fix|edit|write|refactor)\s+(?:it\s+)?(?:on|with|using)\s+@?([\p{L}\p{N}._:/-]+)/u)?.[1];
  if (before && !ignore.has(before)) return normalize(before);
  return after && normalize(after);
}

export function suggestAssignments(text: string, models: readonly TeamModel[]) {
  const value = instruction(text);
  const build = /\b(?:build|implement|write|edit|fix|apply|refactor)\b/u.test(value);
  const builder = builderName(value);
  const reviewFirst = /\b(?:review|audit|verify)\b[^!?\n]{1,180}\b(?:then|and)\b[^!?\n]{1,80}\b(?:build|implement|fix|edit|refactor)\b/u.test(value);
  const requests = value.matchAll(/\b(?:ask|have|get|let|delegate to|review (?:it )?(?:with|by|using))\s+([^!?\n]{1,180}?)(?=\s+(?:to )?(?:review|check|verify|audit|critique|build|implement)\b|[!?\n]|$)/gu);
  const named = Array.from(requests, match => match[1]).join(" ");
  const mentions = (value.match(name) ?? []).filter(raw => raw.startsWith("@"));
  const tokens = [...((named || (mentions.length ? "" : value)).match(name) ?? []), ...mentions];
  const reviewers: TeamModel[] = [];
  const unresolved: string[] = [];
  const seen = new Set<string>();
  for (const raw of tokens) {
    const token = normalize(raw);
    if (token === builder || token.length < 2 || ignore.has(token) || seen.has(token)) continue;
    seen.add(token);
    const matches = resolveMention(token, models);
    const candidate = matches[0];
    if (matches.length === 1 && candidate) {
      if (!reviewers.some(other => routeKey(other) === routeKey(candidate))) reviewers.push(candidate);
    } else if (named || raw.startsWith("@") || matches.length) unresolved.push(token);
    if (seen.size >= 12) break;
  }
  return { build, builder, reviewFirst, reviewers: reviewers.slice(0, 4), unresolved, overflow: reviewers.length > 4 || seen.size >= 12 };
}
