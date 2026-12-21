import type { CloudEnvironmentDefinition } from "@repo/platform-protocol";

export type SetupMessage = { role: string; content: string };

export function setupRequest(name: string) {
  return [
    "Inspect the project and its development instructions. Determine the required tools. Install dependencies in Cloud using the approved command tools, verify startup, and report the commands, results and any blockers.",
    "Keep the setup repeatable. Do not publish, change tracked files, include secrets, or commit anything. Follow the repository instructions and preserve existing work.",
    "End your reply with one fenced json block containing only the following fields. Replace the two empty values with the reusable install script and startup instructions for review.",
    JSON.stringify({ cloudEnvironment: name, installScript: "", startInstructions: "" }),
  ].join("\n");
}

// A reply can propose text for review. It cannot set repository access, save,
// publish, authorize execution, or act as evidence that a command succeeded.
export function setupSuggestion(messages: readonly SetupMessage[] | undefined, draft: CloudEnvironmentDefinition) {
  const last = messages?.at(-1);
  if (last?.role !== "assistant" || typeof last.content !== "string") return;
  const tail = last.content.slice(-24000).trimEnd();
  const fence = "```";
  const start = tail.lastIndexOf(fence + "json");
  if (start < 0 || !tail.endsWith(fence)) return;
  const json = tail.slice(start + fence.length + 4, -fence.length);
  try {
    const value: unknown = JSON.parse(json);
    if (!value || typeof value !== "object" ||
        !("cloudEnvironment" in value) || value.cloudEnvironment !== draft.name ||
        !("installScript" in value) || typeof value.installScript !== "string" || value.installScript.length > 8192 ||
        !("startInstructions" in value) || typeof value.startInstructions !== "string" || value.startInstructions.length > 4096 ||
        (!value.installScript.trim() && !value.startInstructions.trim())) return;
    return { installScript: value.installScript, startInstructions: value.startInstructions };
  } catch {
    return;
  }
}
