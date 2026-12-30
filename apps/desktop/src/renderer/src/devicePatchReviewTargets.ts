import { readDevicePreferences, type ModelPickerHarness } from "@legioncode/client-ui";
import {
  deviceChatSelection, matchesReviewRequest, ModelIdSchema, requestedReviews,
  type HarnessNextSelection, type ReviewRequest,
} from "@repo/platform-protocol";
export { requestedReviews };

export function resolveReviewers(
  requests: ReviewRequest[], choices: readonly { selection: HarnessNextSelection; name: string }[],
): HarnessNextSelection[] {
  const result: HarnessNextSelection[] = [];
  const { newChatAgent, claudeLocalModel, claudeLocalEnabled } = readDevicePreferences();
  for (const request of requests) {
    const { kind, query } = request;
    if (kind === "claude" && !claudeLocalEnabled)
      throw new Error("Claude is disabled on this device. No patch was shared.");
    // Only the user's saved exact choice can disambiguate an omitted model.
    // A missing preference never authorizes picking the first paid model.
    const saved = newChatAgent?.harnessId === kind ? newChatAgent.modelId
      : kind === "claude" ? claudeLocalModel : "";
    if (!query.length && !saved && kind !== "opencode")
      throw new Error("Name the " + kind + " model to use for review.");
    const matches = choices.filter(({ selection }) =>
      selection.harness === kind && matchesReviewRequest(request, selection.modelId) &&
      (query.length || !saved || selection.modelId === saved ||
        (kind === "opencode" && "opencode/" + selection.modelId === saved)));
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
  const choices = (agents ?? []).flatMap(agent => {
    const kind = agent.id;
    if (!agent.openTerminal || (kind !== "codex" && kind !== "opencode" && kind !== "claude")) return [];
    return (agent.models ?? []).flatMap(model => {
      if (!ModelIdSchema.safeParse(model.id).success ||
          (kind === "opencode" && !/^opencode\/[a-z0-9][a-z0-9._-]*-free$/.test(model.id))) return [];
      return [{ selection: deviceChatSelection(kind, model.id), name: model.name }];
    });
  });
  return resolveReviewers(requests, choices);
}
