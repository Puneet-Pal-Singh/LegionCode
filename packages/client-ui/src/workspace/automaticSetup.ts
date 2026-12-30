import { resolveSetupPlan, setupPrompt } from "@legioncode/sdk/cloud-skills";
import type { CloudEnvironmentDefinition, CloudInspectionResult } from "@repo/platform-protocol";
import { setupHeading, type SetupMessage } from "./cloudEnvironmentSetup.js";

type Request = { workspaceId: string; id: string; revision: string | null; prompt: string; expires: number };
// Only a new, private setup explicitly started in this client can publish.
// Opening a transcript, resuming a draft or pasting a prompt grants nothing.
const launches = new Map<string, Request>();

export function beginAutomaticSetup(sessionId: string, workspaceId: string, id: string, revision: string | null) {
  const prompt = setupPrompt;
  for (const [key, request] of launches) if (request.expires <= Date.now()) launches.delete(key);
  launches.set(sessionId, { id, workspaceId, revision, prompt, expires: Date.now() + 30 * 60_000 });
  return prompt;
}

export function matchesAutomaticSetup(input: string, draft: CloudEnvironmentDefinition) {
  if (input === setupPrompt) return true;
  const roots = draft.repositories.map(({ owner, name }, i) => (i ? "cloud-repos/" : "") + owner + "/" + name + (i ? "" : " (root)"));
  // Only collapse exact historical requests. Preserve all user edits.
  return input === [
    setupHeading(draft.name),
    "Set up and publish a private environment for " + roots.join(", ") + ".",
    "Use the Cloud setup skill to inspect each checkout and choose the installer. Publish only after verification.",
    ...(roots.length === 1 ? ["Verify the Web build if supported."] : []),
  ].join("\n");
}

export function pendingSetup(sessionId?: string) {
  return sessionId ? launches.get(sessionId) : undefined;
}

export function canRetrySetup(draft: CloudEnvironmentDefinition, messages?: readonly SetupMessage[]) {
  const first = messages?.find(message => message.role === "user");
  const reply = messages?.at(-1);
  if (!matchesAutomaticSetup(first?.content ?? "", draft) ||
      draft.access?.secrets.length || draft.access?.variables.length) return false;
  if (!draft.installScript && !draft.startInstructions) return true;
  const generated = reply?.role === "assistant" && resolveSetupPlan(reply.content, draft)?.draft;
  return !!generated && generated.installScript === draft.installScript &&
    (!draft.startInstructions || draft.startInstructions === generated.startInstructions);
}

export function takeSetup(sessionId: string, workspaceId: string, revision: string | null, id: string,
  draft: CloudEnvironmentDefinition, pin: Extract<CloudInspectionResult, { kind: "describe" }>,
  messages: readonly SetupMessage[], outcome: string) {
  const launch = launches.get(sessionId);
  if (!launch) return;
  launches.delete(sessionId);
  const last = messages.at(-1);
  const requests = messages.filter(message => message.role === "user");
  if (outcome !== "completed" || launch.expires <= Date.now() || launch.workspaceId !== workspaceId || launch.id !== id ||
      launch.revision !== revision || pin.setupEnvironmentId !== id || !pin.snapshotId ||
      pin.revisions?.length !== draft.repositories.length || requests.length !== 1 ||
      requests[0]?.content !== launch.prompt || last?.role !== "assistant") return;
  return resolveSetupPlan(last.content, draft)?.draft;
}
