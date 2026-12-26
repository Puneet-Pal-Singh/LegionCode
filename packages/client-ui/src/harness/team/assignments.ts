import type { HarnessTeamTarget } from "@legioncode/sdk";
import type { TeamProfile } from "./teamProfileStore.js";

export interface TeamModel extends HarnessTeamTarget {
  canWrite?: boolean;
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
    // The SDK prepends an unquoted attribution line to copied results.
    // It can include a real nickname, but is never a routing instruction.
    .replace(/^[ \t]*Quoted reply from [^\r\n]* for review only[ \t]*$/gimu, " ")
    .replace(/^(?:[ \t]*>| {0,3}\t| {4}).*$/gmu, " ")
    .replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)|\x60{2}[^\n]*?\x60{2}|\x60[^\x60]*(?:\x60|$)|"[^"]*(?:"|$)|“[^”]*(?:”|$)|‘[^’]*(?:’|$)|(?:^|[\s,(])'[^']*(?:'|$)/gu, " ")
    .toLowerCase()
    // Discard emails, paths and malformed mentions as a whole. A qualified
    // model ID can itself contain dots and slashes.
    .replace(/[^\s,()!?]+/gu, raw => {
      if (!raw.includes("@")) return raw;
      const token = raw.replace(/[.;]$/u, "");
      return /^@[\p{L}\p{N}_-]+:?$/u.test(token) || qualified.test(token) ? token : " ";
    });
}

const qualified = /^@[\p{L}\p{N}_.\/-]+:(?:codex|claude|opencode|antigravity)$/u;
const name = /@?[\p{L}\p{N}][\p{L}\p{N}_.:/-]*/gu;

// Normalize role shorthand for suggestions only. Dispatch keeps the user's text.
function roles(value: string) {
  return value
    .replace(/(^|[\s,])(@?[\p{L}\p{N}_.:/-]+)\s+for\s+(?:the\s+)?implementation\b/gu, "$1$2 to implement")
    .replace(/\bfor\s+(?:a\s+|the\s+)?(?:free|zero[- ]cost|no[- ](?:charge|cost))\s+review\b/gu, "for review")
    .replace(/\(\s*free\s*\)/gu, " ")
    .replace(/(^|[\s,])@?(opencode|codex|claude)\s+((?:deepseek|gpt|opus|sonnet|gemini)[\p{L}\p{N}_.\/-]*)(?=,?\s+(?:(?:free\s+model\s+)?for\s+(?:the\s+)?|to\s+)?review\b)/gu, "$1@$3:$2")
    .replace(/(^|[\s,])(@[\p{L}\p{N}_.:/-]+|codex|opencode|claude|gemini),?\s+(?:free\s+model\s+)?for\s+(?:the\s+)?review\b/gu, "$1ask $2 to review");
}

function findProfile(token: string, profiles: readonly TeamProfile[]) {
  return profiles.find(profile => profile.name.toLowerCase() === token);
}

function directReview(value: string, profiles: readonly TeamProfile[]) {
  if (!profiles.length) return "";
  const names = value.match(/^\s*(?:please\s+)?([\w-]+(?:\s*(?:,|\band\b)\s*[\w-]+)*),?\s+(?:to\s+)?(?:review|audit|critique|check|verify)\b/u)?.[1];
  return names && findProfile(names.split(/[\s,]/u)[0] ?? "", profiles) ? names : "";
}

export function suggestsTeam(text: string, profiles: readonly TeamProfile[] = []) {
  const original = instruction(text);
  const value = roles(original);
  if (requiresFreeReview(original) && /\breview(?:er)?\b/u.test(value) &&
      /\b(?:codex|opencode|claude|gemini|deepseek)\b/u.test(value)) return true;
  return (value.match(name) ?? []).some(raw => raw.startsWith("@") && (
    qualified.test(raw) || /^(?:codex|claude|gemini|opencode|antigravity|opus|sonnet)$/u.test(normalize(raw)) ||
    findProfile(normalize(raw), profiles))) ||
    !!directReview(value, profiles) ||
    /\b(?:ask|have|get|use|let|delegate to)\s+(?!to\b)\S[^!?\n]{0,179}\s+(?:review|audit|critique|double.check|check|verify)\b/u.test(value) ||
    /\b(?:review|audit|critique|verify)\s+(?:it\s+)?(?:with|by|using)\s+\S/u.test(value) ||
    /(?:^|\s)@[\p{L}\p{N}_-]+\s+(?:to\s+)?(?:review|audit|build|verify)\b/u.test(value);
}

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

export function resolveMention(token: string, models: readonly TeamModel[], profiles: readonly TeamProfile[] = []) {
  const { alias, harness } = splitMention(normalize(token.toLowerCase()));
  const profile = !harness && findProfile(alias, profiles);
  if (profile) return models.filter(model => model.harness === profile.harness && model.modelId === profile.modelId);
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

function requiresFreeReview(text: string) {
  return /\b(?:free[- ](?:model|review(?:er)?|tier)|(?:zero|no)[- ](?:cost|charge)|without (?:charge|paying)|for free|free of charge)\b/u.test(text)
    || /\(\s*free\s*\)|(?:^|\s)\$\s*0(?:\.0+)?(?!\w|\.\d)|-free:(?:opencode|codex|claude|antigravity)\b/u.test(text);
}

export function suggestAssignments(text: string, models: readonly TeamModel[], profiles: readonly TeamProfile[] = []) {
  const original = instruction(text);
  const value = roles(original);
  const freeReview = requiresFreeReview(original);
  // Model IDs and nicknames such as @fix-it are not build instructions.
  const verbs = value.replace(/@[\w.\/:+-]+/gu, " ");
  const build = /\b(?:build|implement|write|edit|fix|apply|refactor)\b/u.test(verbs);
  const builder = builderName(value);
  const reviewFirst = /\b(?:review|audit|verify)\b[^!?\n]{1,180}\b(?:then|and)\b[^!?\n]{1,80}\b(?:build|implement|fix|edit|refactor)\b/u.test(verbs);
  const requests = value.matchAll(/\b(?:ask|have|get|let|delegate to|(?:review|audit|critique|verify) (?:it )?(?:with|by|using))\s+([^!?\n]{1,180}?)(?=\s+(?:to )?(?:review|check|verify|audit|critique|build|implement)\b|[!?\n]|$)/gu);
  const uses = value.matchAll(/\buse\s+([^!?\n]{1,180}?)\s+(?:to )?(?:review|check|verify|audit|critique)\b/gu);
  const named = [directReview(value, profiles), ...[...requests, ...uses].map(match => match[1])].join(" ").trim();
  const mentions = (value.match(name) ?? []).filter(raw => raw.startsWith("@"));
  const tokens = [...((named || (mentions.length ? "" : value)).match(name) ?? []), ...mentions];
  const reviewers: TeamModel[] = [];
  const mentioned: TeamProfile[] = [];
  const builderProfile = builder ? findProfile(builder, profiles) : undefined;
  const unresolved: string[] = [];
  const seen = new Set<string>();
  for (const raw of tokens) {
    const token = normalize(raw);
    if (token === builder || token.length < 2 || ignore.has(token) || seen.has(token)) continue;
    const profile = findProfile(token, profiles);
    if (profile && !named && !raw.startsWith("@")) continue;
    if (profile) mentioned.push(profile);
    seen.add(token);
    const matches = resolveMention(token, models, profiles);
    const candidate = matches[0];
    if (matches.length === 1 && candidate) {
      if (!reviewers.some(other => routeKey(other) === routeKey(candidate))) reviewers.push(candidate);
    } else if (profile || named || raw.startsWith("@") || matches.length) unresolved.push(token);
    if (seen.size >= 12) break;
  }
  const expected = builderProfile ? builderProfile.modelId.toLowerCase() + ":" + builderProfile.harness : builder;
  return { build, builder: expected, builderProfile, reviewFirst, freeReview, mentioned, reviewers: reviewers.slice(0, 4),
    unresolved, overflow: reviewers.length > 4 || seen.size >= 12 };
}
