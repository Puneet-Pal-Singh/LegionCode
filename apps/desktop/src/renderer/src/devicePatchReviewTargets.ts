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
    const candidates = choices.filter(({ selection }) =>
      selection.harness === kind && matchesReviewRequest(request, selection.modelId) &&
      (query.length || !saved || selection.modelId === saved ||
        (kind === "opencode" && "opencode/" + selection.modelId === saved)));
    const preferred = candidates.filter(({ selection }) => selection.modelId === saved ||
      (kind === "opencode" && "opencode/" + selection.modelId === saved));
    const matches = preferred.length && candidates.length > 1 ? preferred : candidates;
    const selected = matches[0]?.selection;
    if (!selected || matches.length !== 1 || result.some(target => target.harness === kind))
      throw new Error("Name one available " + kind + " model for review. No patch was shared.");
    result.push(selected);
  }
  return result;
}

export async function devicePatchReviewTargets(
  input: string, agents: readonly ModelPickerHarness[] | undefined,
): Promise<HarnessNextSelection[] | undefined> {
  const requests = requestedReviews(input);
  if (!requests.length) return;
  const choices: { selection: HarnessNextSelection; name: string }[] = (agents ?? []).flatMap(agent => {
    const kind = agent.id;
    if (kind !== "claude") return [];
    return (agent.models ?? []).flatMap(model => {
      if (!ModelIdSchema.safeParse(model.id).success) return [];
      return [{ selection: deviceChatSelection(kind, model.id), name: model.name }];
    });
  });
  if (requests.some(request => request.kind === "codex")) {
    const catalog = await window.desktop.localProviderCatalog("codex-review");
    if (catalog.error) throw new Error(catalog.error);
    for (const model of catalog.models) {
      if (!ModelIdSchema.safeParse(model.id).success) continue;
      choices.push({ selection: deviceChatSelection("codex", model.id), name: model.name });
    }
  }
  if (requests.some(request => request.kind === "opencode")) {
    const catalog = await window.desktop.localProviderCatalog("public-review");
    if (catalog.error) throw new Error(catalog.error);
    for (const model of catalog.models) {
      if (!ModelIdSchema.safeParse(model.id).success || !/^opencode\/[a-z0-9][a-z0-9._-]*-free$/.test(model.id)) continue;
      choices.push({ selection: deviceChatSelection("opencode", model.id), name: model.name });
    }
  }
  return resolveReviewers(requests, choices);
}
