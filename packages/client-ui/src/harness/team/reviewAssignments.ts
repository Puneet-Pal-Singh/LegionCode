import type { HarnessTeamTarget } from "@legioncode/sdk";
import { isPublicFree, resolveMention, routeKey, type TeamModel } from "./assignments.js";
import type { TeamProfile } from "./teamProfileStore.js";

type Focus = NonNullable<HarnessTeamTarget["focus"]>;

export const focusLabel: Record<Focus, string> = {
  architecture: "Architecture",
  correctness: "Correctness",
  performance: "Performance",
  security: "Security",
  usability: "UI & usability",
};

type Intent = { token: string; focus?: Focus };

// Match against the eligible catalog again when a user resolves a nickname,
// model family or account manually. Never infer a job from picker position.
export function reviewAssignments(
  intents: readonly Intent[], options: readonly TeamModel[], profiles: readonly TeamProfile[],
  reviewers: readonly TeamModel[], freeOnly: boolean,
) {
  const eligible = freeOnly ? options.filter(isPublicFree) : options;
  const assigned = new Map<string, Focus>();
  const missing: (Intent & { choices: TeamModel[] })[] = [];
  const claimed = new Set<string>();
  const order = new Map<TeamModel, number>();
  const requests = intents.map((intent, index) => ({
    ...intent, index, choices: resolveMention(intent.token, eligible, profiles),
  }));
  // Resolve specific requests before broad ones such as "Codex".
  for (const request of [...requests].sort((a, b) => a.choices.length - b.choices.length)) {
    const matches = reviewers.filter(model => request.choices.includes(model) && !claimed.has(routeKey(model)));
    const [match] = matches;
    if (matches.length !== 1 || !match) {
      missing.push(request);
      continue;
    }
    const key = routeKey(match);
    claimed.add(key);
    order.set(match, request.index);
    if (request.focus) assigned.set(key, request.focus);
  }
  const reviewersInOrder = [...reviewers].sort((a, b) =>
    (order.get(a) ?? intents.length) - (order.get(b) ?? intents.length));
  return { assigned, missing, reviewersInOrder };
}
