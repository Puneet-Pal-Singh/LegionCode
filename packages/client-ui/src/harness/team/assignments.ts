import type { HarnessTeamTarget } from "@legioncode/sdk";
import type { TeamProfile } from "./teamProfileStore.js";

export interface TeamModel extends HarnessTeamTarget {
  accountRevision: string;
  canWrite?: boolean;
  account: string;
  model: string;
}

export function isPublicFree(model: TeamModel) {
  return model.harness === "opencode" && model.publicFree === true;
}

export function routeKey(target: HarnessTeamTarget) {
  const route = [target.harness, target.instanceId, target.connectionId, target.accountRevision, target.modelId];
  return JSON.stringify(target.publicFree ? [...route, "publicFree"] : route);
}

export function captureTarget({ harness, instanceId, connectionId, accountRevision, modelId, label, publicFree }: TeamModel): HarnessTeamTarget {
  return { harness, instanceId, connectionId, accountRevision, modelId, label, ...(publicFree && { publicFree }) };
}

// Suggestions never authorize a call. Keep pasted examples and quoted replies inert.
export function maskExamples(text: string) {
  const blank = (value: string) => " ".repeat(value.length);
  return text.slice(0, 100_000)
    .replace(/^ *~~~[\s\S]*?(?:^ *~~~.*$|(?![\s\S]))/gmu, blank)
    // The SDK prepends an unquoted attribution line to copied results.
    // It can include a real nickname, but is never a routing instruction.
    .replace(/^[ \t]*Quoted reply from [^\r\n]* for review only[ \t]*$/gimu, blank)
    .replace(/^(?:[ \t]*>| {0,3}\t| {4}).*$/gmu, blank)
    .replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)|\x60{2}[^\n]*?\x60{2}|\x60[^\x60]*(?:\x60|$)|@?"(?:\\[\s\S]|[^"\\])*(?:"|\\?$)|“[^”]*(?:”|$)|‘[^’]*(?:’|$)|(?:^|[\s,(])'[^']*(?:'|$)/gu, blank);
}

function instruction(text: string) {
  return maskExamples(text)
    .replace(/^[ \t]*(?:(?:for example|e\.g\.)[,: ]|(?:examples?|sample prompt)[ \t]*:).*$/gimu, " ")
    .replace(/[ \t]+/gu, " ")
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
const modelAlias = /^(?:codex|claude|gemini|opencode|antigravity|opus|sonnet)$/u;
const harnessAlias = /^(?:codex|claude|opencode|antigravity)$/u;
const name = /@?[\p{L}\p{N}][\p{L}\p{N}_.:/-]*/gu;

// Normalize role shorthand for suggestions only. Dispatch keeps the user's text.
function roles(value: string) {
  return value
    // Mask negative role clauses only after retaining the original price constraints.
    .replace(/(^|[\s,])@?[\w.:/-]{1,270}\s+(?=(?:should not|must not|does not|not)\s+(?:to\s+)?(?:review|verify|check|audit|implement|build)\b)/gu, "$1")
    .replace(/(^|[\s,;])(?:should not|must not|does not|do not|don['’]t|never|avoid|not(?! only\b)|without|except)\b.*?(?=\bbut\b|[,;!?\n]|\.(?:\s|$)|$)/gu, "$1")
    .replace(/(^|[\s,])(@?[\w./:-]+)\s+(implements|builds|reviews|checks|audits|verifies)(?=[\s,;.!?]|$)/gu,
      (_, space: string, actor: string, verb: string) => space + actor + " " + (verb === "verifies" ? "verify" : verb.slice(0, -1)))
    .replace(/\bfor\s+(?:the\s+)?(architecture|security|performance|correctness|usability|ui|ux)\s+(?:review|verification|audit|check)\b/gu, "to review $1")
    .replace(/(^|[\s,])(@?[\p{L}\p{N}_.:/-]+)\s+for\s+(?:the\s+)?implementation\b/gu, "$1$2 to implement")
    .replace(/(^|[\s,])@?(claude|anthropic)(?: code)?\s+(opus|sonnet|haiku):?(?=\s+(?:to\s+)?(?:build|implement|fix|edit|write|refactor)\b)/gu, "$1$3:$2")
    .replace(/\b(with|using|on)\s+(claude|anthropic)(?: code)?\s+(opus|sonnet|haiku)(?![\w-])/gu, "$1 $3:$2")
    .replace(/\bfor\s+(?:a\s+|the\s+)?(?:free|zero[- ]cost|no[- ](?:charge|cost))\s+review\b/gu, "for review")
    .replace(/\(\s*(?:free(?:[- ]tier)?|\$\s*0(?:\.0+)?)\s*\)|\b(?:for|only if) free\b(?![- ]tier\b)/gu, " ")
    .replace(/(^|[\s,])@?(opencode|codex|claude)\s+((?:deepseek|gpt|opus|sonnet|gemini)[\p{L}\p{N}_.\/-]*|[\w./-]{1,256}-free)(?=,?\s+(?:(?:free\s+model\s+)?for\s+(?:the\s+)?|to\s+)?(?:review|verify|audit|check|critique)\b)/gu, "$1@$3:$2")
    .replace(/\b(with|using|by)\s+(opencode|codex|claude)\s+([\w./-]{1,256}-free)\b/gu, "$1 @$3:$2")
    .replace(/(^|[\s,])(@[\p{L}\p{N}_.:/-]+|codex|opencode|claude|gemini|deepseek),?\s+(?:free\s+model\s+)?for\s+(?:the\s+)?review\b/gu, "$1$2 to review");
}

function findProfile(token: string, profiles: readonly TeamProfile[]) {
  return profiles.find(profile => profile.name.toLowerCase() === token);
}

type ReviewIntent = {
  token: string;
  focus?: "architecture" | "correctness" | "usability" | "performance" | "security";
};

function reviewFocus(subject: string): ReviewIntent["focus"] {
  if (/\b(?:architecture|architectural|structure|design patterns?)\b/u.test(subject)) return "architecture";
  if (/\b(?:security|vulnerabilities|permissions|authentication)\b/u.test(subject)) return "security";
  if (/\b(?:performance|speed|latency|efficiency)\b/u.test(subject)) return "performance";
  if (/\b(?:ui|ux|usability|interface|layout|accessibility|visuals?)\b/u.test(subject)) return "usability";
  if (/\b(?:correctness|changes?|diff|patch|implementation|bugs?|regressions?)\b/u.test(subject)) return "correctness";
}

function isAgent(raw: string, profiles: readonly TeamProfile[]) {
  const token = normalize(raw);
  return raw.startsWith("@") || modelAlias.test(token) || token === "deepseek" || !!findProfile(token, profiles);
}

// Collect only the subject list attached to each review verb. Keep offsets so
// standalone mentions and mixed bare/qualified groups retain prompt order.
function reviewRoles(value: string, profiles: readonly TeamProfile[]) {
  const roles = new Map<number, ReviewIntent["focus"]>();
  const separator = /^\s*(?:,|,?\s*and)\s*$/u;
  const words = [...value.matchAll(name)].filter(word => word[0] !== "and");
  for (const [i, verb] of words.entries()) {
    if (!/^(?:review|audit|critique|check|verify|double-check)[.:]?$/u.test(verb[0])) continue;
    const suffix = value.slice(verb.index + verb[0].length, verb.index + 200);
    const subject = suffix.split(/[,;.!?\n]|\b(?:and|then|with|using|by|review|audit|verify|check)\b/u, 1)[0] ?? "";
    const focus = reviewFocus(subject);
    let end = verb.index;
    const last = words[i - 1]?.[0] === "to" ? i - 2 : i - 1;
    const group: number[] = [];
    for (let j = last; j >= 0; j--) {
      const word = words[j];
      if (!word || ignore.has(normalize(word[0]))) break;
      const gap = value.slice(word.index + word[0].length, end);
      if (j === last ? !/^,?\s+(?:to\s+)?$/u.test(gap) : !separator.test(gap)) break;
      group.push(word.index);
      end = word.index;
      // Explicit lists retain missing nicknames. Otherwise an object from the
      // preceding clause ("implement this feature, Codex review") isn't a name.
      const prefix = value.slice(Math.max(0, end - 32), end);
      if (/\b(?:ask|have|get|let|use|delegate to)\s+$/u.test(prefix)) {
        for (const index of group) roles.set(index, focus);
        break;
      }
      if (isAgent(word[0], profiles)) roles.set(end, focus);
    }
    const after = suffix.match(/^\s+(?:(?:it|this|the [\w-]+)\s+)?(?:with|by|using)\s+/u);
    if (!after) continue;
    const start = verb.index + verb[0].length + after[0].length;
    end = start;
    for (const word of suffix.slice(after[0].length).matchAll(name)) {
      if (word[0] === "and") continue;
      const index = start + word.index;
      if (ignore.has(normalize(word[0])) || (index !== start &&
          (!isAgent(word[0], profiles) || !separator.test(value.slice(end, index))))) break;
      roles.set(index, focus);
      end = index + word[0].length;
    }
  }
  return roles;
}

export function isModelFileCollision(path: string, profiles: readonly TeamProfile[]): boolean {
  const token = path.toLowerCase().replace(/[.;]$/u, "");
  const alias = normalize(token);
  return qualified.test("@" + token) || modelAlias.test(alias) || !!findProfile(alias, profiles) || alias.endsWith("-free");
}

export function suggestsTeam(text: string, profiles: readonly TeamProfile[] = []) {
  const original = instruction(text);
  const value = roles(original);
  if (hasFreeRequirement(original) && /\b(?:review(?:ers?)?|audit|critique|verify|check)\b/u.test(value)) return true;
  return (value.match(name) ?? []).some(raw => raw.startsWith("@") && (
    qualified.test(raw) || modelAlias.test(normalize(raw)) ||
    findProfile(normalize(raw), profiles))) ||
    reviewRoles(value, profiles).size > 0 ||
    /(?:^|\s)@[\p{L}\p{N}_-]+\s+(?:to\s+)?(?:review|audit|build|verify)\b/u.test(value);
}

const ignore = new Set(["and","with","for","then","to","the","on","it","in","a","an","my","by","ask","have","get","use","let","also","please","review","build","code","check","this","that","using","from","run","implement","as","agent","agents","reviewers","of","draft","verify","audit","critique","after"]);

export function isReservedName(token: string) {
  return ignore.has(token) || modelAlias.test(token) || /^(?:fix|edit|write|refactor|apply|delegate|double-check)$/u.test(token);
}

function normalize(token: string) {
  return token.replace(/^@|[.:]+$/gu, "");
}

function matchesName(label: string, token: string) {
  const value = label.toLowerCase();
  return value === token || value.split(/[^\p{L}\p{N}]+/u).includes(token);
}

function splitMention(token: string) {
  const qualifier = token.match(/:(codex|claude|opencode|antigravity|anthropic)$/u);
  return { alias: qualifier ? token.slice(0, qualifier.index) : token, harness: qualifier?.[1] };
}

export function matchesBuilder(token: string, route: { source: string; modelId: string }) {
  const { alias, harness } = splitMention(normalize(token.toLowerCase()));
  if (!harness && harnessAlias.test(alias)) return route.source.toLowerCase() === alias;
  // Family shorthand is scoped to the requested source. Full IDs stay exact.
  if (harness && /^(?:opus|sonnet|haiku|deepseek|gemini)$/u.test(alias))
    return route.source.toLowerCase() === harness && matchesName(route.modelId, alias);
  return harness ? route.source.toLowerCase() === harness && route.modelId.toLowerCase() === alias
    : matchesName(route.source, alias) || matchesName(route.modelId, alias);
}

export function resolveMention(token: string, models: readonly TeamModel[], profiles: readonly TeamProfile[] = []) {
  const { alias, harness } = splitMention(normalize(token.toLowerCase()));
  const profile = !harness && findProfile(alias, profiles);
  if (profile) return models.filter(model => model.harness === profile.harness && model.modelId === profile.modelId);
  const pool = harness ? models.filter(model => model.harness === harness) : models;
  if (!harness && harnessAlias.test(alias)) return pool.filter(model => model.harness === alias);
  const byId = pool.filter(model => model.modelId.toLowerCase() === alias);
  if (byId.length) return byId;
  const exact = pool.filter(model => [model.model, model.account, model.account.split(" · ")[0]]
    .some(label => label?.toLowerCase() === alias));
  return exact.length ? exact : pool.filter(model =>
    [model.harness, model.model, model.modelId].some(label => matchesName(label, alias)));
}

function builderToken(value: string) {
  const before = value.match(/(?:^|[\s,])(@?[\p{L}\p{N}._:/-]+)\s+(?:to\s+)?(?:build|implement|fix|edit|write|refactor)\b/u)?.[1];
  const after = value.match(/\b(?:build|implement|fix|edit|write|refactor)\s+(?:it\s+)?(?:on|with|using)\s+(@?[\p{L}\p{N}._:/-]+)/u)?.[1];
  // A preceding sentence or a price qualifier cannot name the builder.
  const candidate = before && !before.endsWith(".") && !ignore.has(normalize(before)) ? before : after;
  return candidate && !/^free[.:]?$/u.test(candidate) ? candidate : undefined;
}

export function requiresFreeReview(text: string): boolean {
  return hasFreeRequirement(instruction(text));
}

// Only relax the price guard for a separately priced review. This does
// not select a model or dispatch a job.
function reviewPriceOnly(value: string, builder: string | undefined) {
  if (/\b(?:only|every|all|both|exclusively|entirely|everything)\b/u.test(value)) return false;
  const step = value.split(/\b(?:and then|then|and) /u).at(-1)?.trim().replace(/[.!?]$/u, "");
  if (step && (/^(?:review|audit|verify) (?:(?:it|the (?:saved )?changes) )?(?:with|using) (?:(?:a|one|two|three|four|[1-4]) )?free (?:models?|agents?|reviewers?)$/u.test(step) ||
      /^(?:have|ask) (?:(?:a|the|one|two|three|four|[1-4]) )?(?:eligible )?free (?:reviewers?|models?|agents?) (?:to )?(?:review|audit|verify) (?:it|the (?:saved )?changes)$/u.test(step))) {
    const request = value.slice(0, value.lastIndexOf(step));
    return /\b(?:build|implement|fix|edit|write|refactor)\b/u.test(request) &&
      !/\bfree\b/u.test(request) && !hasFreeRequirement(request);
  }
  if (!builder || (!builder.startsWith("@") && !modelAlias.test(splitMention(normalize(builder)).alias))) return false;
  const rest = value
    .replace(/@[\w./-]{1,192}-free:opencode(?=,?\s+(?:(?:free\s+model\s+)?for\s+(?:the\s+)?(?:free\s+)?|to\s+)?review\b)/gu, " ")
    .replace(/\breview\s+(?:it\s+)?(?:with|using|by)\s+@[\w./-]{1,192}-free:opencode\b/gu, "review")
    .replace(/\b(?:free|zero[- ]cost|no[- ](?:cost|charge))(?:[- ](?:model|agent))?\s+(?:for\s+(?:the\s+)?)?review(?:ers?)?\b/gu, " ")
    .replace(/\b(?:review|audit|verify)\s+(?:it\s+)?for free\b/gu, " ");
  return rest !== value && !hasFreeRequirement(rest);
}

function assignmentIntent(text: string) {
  const original = instruction(text);
  const value = roles(original);
  const token = builderToken(value);
  const freeReview = hasFreeRequirement(original);
  const freeBuilder = freeReview && !reviewPriceOnly(original, token);
  return { value, builder: token && normalize(token), freeReview, freeBuilder };
}

export function requiresFreeBuilder(text: string) {
  return assignmentIntent(text).freeBuilder;
}

function hasFreeRequirement(value: string) {
  // In a standalone comparison, “free” describes the subject. A second
  // instruction or a spending constraint still goes through the guards below.
  if (/^(?:please |(?:can|could) you )?(?:compare|list|rank|describe) (?:the |best |top |two |three |four |\d+ ){0,3}free (?:ai |coding |code review )?(?:models|agents|providers|reviewers)(?: for (?:code review|coding|development|programming))?[.?!]?$/u.test(value.trim()))
    return false;
  // A price ceiling on the entire run applies even when no model is named.
  if (/\b(?:workflow|request|job|task|run|builder|build|implementation|everything|all steps|both steps|every step|it all|all of (?:it|this))\s+(?:(?:is|are|must (?:be|stay|remain)|should be|has to be)\s+)?(?:(?:completely|entirely|strictly|100%)\s+)?free\b(?![- ]tier)/u.test(value)
    || /\b(?:keep|make) (?:it|this|that) (?:entirely |completely )?free\b(?![- ]tier)/u.test(value)) return true;
  if (/\b(?:no|nothing|avoid|without|never|do\s+not|don['’]t|must not)\s+(?:(?:use|using|call|run|choose|select|allow)\s+)?(?:(?:a|any|the)\s+)?(?:paid|billable|charges?|spending)\b/u.test(value)
    || /\b(?:do not|don['’]t|never) (?:pay|spend|charge)\b/u.test(value)
    || /\b(?:only\s+(?:use\s+)?free|free of cost|no fees?|free[- ](?:builders?|builds?|implementation|tasks?|jobs?|calls?|turns?))\b/u.test(value)) return true;
  // Both "free AI models" and "models that are free" constrain routing.
  // Require a routing noun so "review the free tier signup page" stays ordinary text.
  if (/\bfree[- ](?:(?:ai|llm|language|large|coding|code[- ]review|local|cloud|hosted|open[- ]source)[- ]){0,3}(?:models?|agents?|reviewers?|llms?|providers?|harness(?:es)?)\b/u.test(value)
    || /\b(?:models?|agents?|reviewers?|llms?|providers?|harness(?:es)?)\s+(?:(?:that|which)\s+)?(?:is|are|must be|should be)\s+(?:(?:completely|entirely|strictly|100%)\s+)?free\b/u.test(value)) return true;
  if (/\b(?:free[- ](?:reviews?|requests?|only|version)|(?:zero|no)[- ](?:cost|charge)|without (?:charge|paying)|for free(?![- ]tier)|(?:only if|must be) free|free of charge)\b/u.test(value)
    || /\(\s*free(?:[- ]tier)?\s*\)|(?:^|[\s(:,=])\$\s*0(?:\.0+)?(?!\w|\.\d)/u.test(value)) return true;

  // Keep descriptions such as "review the free tier signup page" out of routing.
  if (/\bfree[- ]tier(?=$|[.,;!?)]|\s+(?:to|for|of|only|models?|review)\b)/u.test(value)
    || /\bfree\s+(?:@|codex\b|opencode\b|claude\b|gemini\b|deepseek\b)/u.test(value)
    || /(?:@[\w.:/-]{1,270}|\b(?:review|reviewer|model|opencode|codex|claude|gemini|deepseek))\s+free(?=$|[.,;!?)]|\s+(?:for|to|review)\b)/u.test(value)) return true;

  // Match model suffixes without treating "dependency-free code" as a cost constraint.
  return /(?:^|[\s,(])(?:@|(?:ask|use|using|with|model|opencode|codex|claude)\s+)[\w./-]{0,256}-free(?=:(?:opencode|codex|claude|antigravity)\b|[\s,;)!?]|\.(?:\s|$)|$)/u.test(value)
    || /-free(?=:(?:opencode|codex|claude|antigravity)\b|\s+(?:(?:to|for) )?(?:review|audit|check|verify)\b)/u.test(value);
}

export function suggestAssignments(text: string, models: readonly TeamModel[], profiles: readonly TeamProfile[] = []) {
  const { value, builder, freeReview, freeBuilder } = assignmentIntent(text);
  const eligible = freeReview ? models.filter(isPublicFree) : models;
  // Model IDs and nicknames such as @fix-it are not build instructions.
  const verbs = value.replace(/@[\w.\/:+-]+/gu, " ");
  const firstBuild = verbs.search(/\b(?:build|implement|write|edit|fix|apply|refactor)\b/u);
  const build = firstBuild >= 0;
  const reviewFirst = build && /\b(?:review|audit|verify|check|critique)\b[^!?\n]{0,180}(?:\b(?:then|and)\b|,)[^!?\n]{0,80}$/u
    .test(verbs.slice(0, firstBuild));
  const reviewIntents: ReviewIntent[] = [];
  const requests = reviewRoles(value, profiles);
  const reviewers: TeamModel[] = [];
  const mentioned: TeamProfile[] = [];
  const builderProfile = builder ? findProfile(builder, profiles) : undefined;
  const unresolved: string[] = [];
  const seen = new Set<string>();
  for (const word of value.matchAll(name)) {
    const raw = word[0];
    if (!raw.startsWith("@") && !requests.has(word.index)) continue;
    const focus = requests.get(word.index);
    const token = normalize(raw);
    if (token === builder || token.length < 2 || ignore.has(token) || seen.has(token)) continue;
    // Counts qualify the requested group. Explicit @mentions still name profiles.
    if (/^(?:one|two|three|four|eligible)$/u.test(raw) &&
        /^\s+(?:eligible\s+)?(?:free\s+)?(?:models?|agents?|reviewers?)\b/u.test(value.slice(word.index + raw.length))) continue;
    const profile = findProfile(token, profiles);
    if (freeReview && !profile && !raw.startsWith("@") && /^(?:free|models?|tier|only|version)$/u.test(token)) continue;
    reviewIntents.push(focus ? { token, focus } : { token });
    if (profile) mentioned.push(profile);
    seen.add(token);
    const matches = resolveMention(token, eligible, profiles);
    const candidate = matches[0];
    if (matches.length === 1 && candidate) {
      if (!reviewers.some(other => routeKey(other) === routeKey(candidate))) reviewers.push(candidate);
    } else unresolved.push(token);
    if (seen.size >= 12) break;
  }
  const expected = builderProfile ? builderProfile.modelId.toLowerCase() + ":" + builderProfile.harness : builder;
  return { build, builder: expected, builderProfile, reviewFirst, freeReview, freeBuilder, mentioned, reviewers: reviewers.slice(0, 4),
    reviewIntents, unresolved, overflow: reviewers.length > 4 || seen.size >= 12 };
}
