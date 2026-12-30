import type { ModelPickerHarness } from "@legioncode/client-ui";
import { deviceChatSelection, ModelIdSchema, type HarnessNextSelection } from "@repo/platform-protocol";

import { matchesReviewRequest, requestedReviews, reviewersPerTarget, reviewWords, type ReviewRequest } from "@repo/platform-protocol";
export { requestedReviews };

export function resolveReviewers(
  requests: ReviewRequest[], choices: readonly { selection: HarnessNextSelection; name: string }[],
): HarnessNextSelection[] {
  const result: HarnessNextSelection[] = [];
  for (const { kind, query } of requests) {
    const options = choices.filter(({ selection, name }) => {
      if (selection.harness !== kind) return false;
      return matchesReviewRequest({ kind, query }, selection.modelId, name);
    });
    const exact = options.filter(({ selection }) =>
      reviewWords(selection.modelId.replace(/^opencode\//, "")).join(" ") === query.join(" "));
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
  const routes = resolveReviewers(requests, choices);
  return Array.from({ length: reviewersPerTarget(input, routes.length) }, () => routes).flat();
}
