import type { CloudEnvironmentDefinition } from "@repo/platform-protocol";

export type SetupMessage = { role: string; content: string };

export type SetupChat = { sessionId: string; title: string; repository: string; prompt: string };
export const setupHeading = (name: string) => "Cloud environment setup · " + name;

export function setupRequest(draft: CloudEnvironmentDefinition) {
  const roots = draft.repositories.map(({ owner, name }, i) => i ? "cloud-repos/" + owner + "/" + name : owner + "/" + name + " (workspace root)");
  return [
    setupHeading(draft.name),
    "Inspect these checked-out repositories: " + roots.join(", ") + ". Confirm each revision, branch, status, diffs and repository instructions. Preserve existing work.",
    "Compare project version pins and lockfiles with installed tools. Use approved command tools to prepare dependencies and verify the build, then repeat with a clean cache where safe. Report commands, failures, retries and gaps.",
    "Keep the setup private. No repository edits, tests or fixtures added or changed, Git mutations, delegation, publication, permission changes or secrets. Keep planning and architecture documents out of Git. Respect the project’s commit rules for any later work.",
    "Propose a repeatable Bash installer using relative paths. It runs at the root without Git metadata or credentials. Only workspace files persist. Include startup and verification guidance.",
    "End with one fenced json block using these fields for review.",
    JSON.stringify({ cloudEnvironment: draft.name, installScript: "", startInstructions: "" }),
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
