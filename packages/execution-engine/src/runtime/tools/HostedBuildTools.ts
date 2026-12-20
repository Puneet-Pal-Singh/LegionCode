import type { CoreTool } from "ai";
import { enforceCodingToolFloor, getCodingCoreToolRegistry, getCodingToolDefinition } from "./CodingToolRegistry.js";
import { discoveryDefinition, discoveryResult, discoverySchema, DiscoveryError, searchTools } from "./ToolDiscovery.js";
import { webSearchDefinition } from "./WebSearchTool.js";

// Per-turn only. Keep the provider and authorization views in sync while the
// capability manifest retains the fixed upper bound for this Build.
export function selectHostedBuildTools(metadata?: Record<string, unknown>, requested?: readonly string[], ownsNativeCommands = false) {
  const capabilities = [
    ...webSearchDefinition.requiredBackendCapabilities,
    ...discoveryDefinition.requiredBackendCapabilities,
  ];
  const eligible = enforceCodingToolFloor(getCodingCoreToolRegistry(capabilities), metadata, capabilities);
  const tools: Record<string, CoreTool> = {};
  const deferred = new Map<string, CoreTool>();
  for (const [id, tool] of Object.entries(eligible)) {
    const definition = getCodingToolDefinition(id);
    if (!definition || definition.permission.mode === "deny") continue;
    if (definition.sandboxClass === "shell" && !ownsNativeCommands) continue;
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
  let selected: string | undefined;
  return {
    tools,
    available,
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
      // Supply exactly one additional canonical schema on the next provider
      // step. Never dispatch here or wrap the typed tool in a generic call.
      if (selected) {
        delete tools[selected];
        available.delete(selected);
      }
      selected = request.tool;
      tools[selected] = tool;
      available.add(selected);
      return discoveryResult({ enabled: selected, instruction: "Call this tool directly using its registered schema." });
    },
  };
}

export type HostedBuildTools = ReturnType<typeof selectHostedBuildTools>;
