import { reviewInstructions, teamCapabilities, type HostedTeamPort } from "./HostedTeamTools.js";
import { pullRequestCapabilities } from "./PullRequestTools.js";
import type { CoreTool } from "ai";
import { enforceCodingToolFloor, getCodingCoreToolRegistry, getCodingToolDefinition } from "./CodingToolRegistry.js";
import { discoveryDefinition, discoveryResult, discoverySchema, DiscoveryError, searchTools } from "./ToolDiscovery.js";
import { webSearchDefinition } from "./WebSearchTool.js";

// Per-turn only. Keep the provider and authorization views in sync while the
// capability manifest retains the fixed upper bound for this Build.
export function selectHostedBuildTools(metadata?: Record<string, unknown>, requested?: readonly string[], ownsNativeCommands = false, supportsPullRequests = false, supportsTeam = false, supportsReviews = false, savedReviewStatus?: HostedTeamPort["savedReviewStatus"] | "byok_required", supportsWriters = false, workspaceChecks = false) {
  const capabilities = [
    ...(supportsTeam ? teamCapabilities : []),
    ...(supportsPullRequests ? pullRequestCapabilities : []),
    ...webSearchDefinition.requiredBackendCapabilities,
    ...discoveryDefinition.requiredBackendCapabilities,
  ];
  const eligible = enforceCodingToolFloor(getCodingCoreToolRegistry(capabilities), metadata, capabilities);
  const tools: Record<string, CoreTool> = {};
  const deferred = new Map<string, CoreTool>();
  const selected = (id: string) => !requested?.length || requested.includes(id);
  const savedChanges = supportsReviews && savedReviewStatus === "available" && selected("task_review_changes");
  for (const [id, tool] of Object.entries(eligible)) {
    if (id === "task_writer_status" && (!supportsWriters || !selected(id))) continue;
    const definition = getCodingToolDefinition(id);
    if ((id === "task_writer_models" || id === "task_write") &&
        (!supportsWriters || savedReviewStatus !== "available" || !selected("task_write"))) continue;
    if (id === "task_review_changes" && !savedChanges) continue;
    if (id === "task_delegate" && !supportsReviews) continue;
    if (id === "task_models" && !savedChanges && !(supportsReviews && selected("task_delegate"))) continue;
    if (!definition || definition.permission.mode === "deny") continue;
    if (definition.sandboxClass === "shell" && !ownsNativeCommands && !(workspaceChecks && id === "bash")) continue;
    // Signed task dispatch requires a closure receipt for this exact command.
    // These plugins use the legacy Git runner or a separate network transport,
    // neither of which can produce that receipt. Dispatch would fence the lease.
    // Reviewed artifact Git and original-checkout snapshots have separate owners.
    if (ownsNativeCommands && ["git", "github", "github_cli"].includes(definition.route.plugin)) continue;
    if (definition.sandboxClass === "network" ||
        (definition.sandboxClass === "git" && definition.permission.mode === "approval_required")) {
      // Hosted runs may start with an empty provider record before tool selection.
      if (!requested?.length || requested.includes(id)) deferred.set(id, tool);
    } else {
      tools[id] = tool;
    }
  }
  if (!deferred.size) delete tools[discoveryDefinition.id];
  const available = new Set(Object.keys(tools));

  return {
    tools,
    available,
    writerInstructions: deferred.has("task_write") && available.has("task_writer_models")
      ? "Only when explicitly asked to delegate implementation to another writer, call task_writer_models then tool_discover for task_write. Use the requested harness and model only. Never substitute a text reviewer, spend on a free-only request, or launch for a comparison. Ask if ambiguous. Each approved writer starts independently from the remote branch, without local edits or chat history. Report the linked session ID. Never claim completion on admission, retry uncertainty, or promise automatic integration."
      : "",
    reviewInstructions: deferred.has("task_review_changes") && available.has("task_models")
      ? reviewInstructions
      : savedReviewStatus === "already_scheduled" ? "Review already coordinated separately. Do not schedule another."
      : savedReviewStatus === "byok_required" ? "Saved change reviews require a Native BYOK build."
      : savedReviewStatus === "available" ? "Saved change review was not selected for this build."
      : "Hosted saved change review runtime unavailable.",
    manifestIds: [...available, ...deferred.keys()],
    discover(input: unknown) {
      const request = discoverySchema.parse(input);
      if (!request.tool) {
        return searchTools(Array.from(deferred.keys(), (tool) => ({
          tool, description: getCodingToolDefinition(tool)?.description ?? "",
        })), request);
      }
      const tool = deferred.get(request.tool);
      if (!tool || request.server)
        throw new DiscoveryError("Integration unavailable for this Build.");
      // Parallel discoveries must not invalidate another tool while it
      // awaits approval. Only this turn's eligible schemas can be activated.
      const selected = request.tool;
      tools[selected] = tool;
      available.add(selected);
      return discoveryResult({ enabled: selected, instruction: "Call this tool directly using its registered schema." });
    },
  };
}

export type HostedBuildTools = ReturnType<typeof selectHostedBuildTools>;
