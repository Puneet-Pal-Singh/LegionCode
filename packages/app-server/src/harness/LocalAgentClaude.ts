import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { selectedClaudeEnvironment, type ClaudeDriver } from "@repo/harness-claude/server";
import {
  CLAUDE_AGENT_SDK_VERSION, CLAUDE_CODE_VERSION, CLAUDE_TRANSPORT_FAMILY,
} from "@repo/harness-claude/settings";
import type { LocalAgentKey } from "./LocalAgentKey.js";

export function localClaude(key: LocalAgentKey) {
  const { scope } = key;
  if (scope.transport !== CLAUDE_TRANSPORT_FAMILY || scope.runtimeVersion !== CLAUDE_CODE_VERSION ||
      scope.protocolVersion !== CLAUDE_AGENT_SDK_VERSION)
    throw new Error("Unsupported local Claude runtime");

  const claudeOptions: ConstructorParameters<typeof ClaudeDriver>[0] = {
    resolveBinding: async ({ selection, processGeneration, signal }) => {
      const admitted = key.bind(selection, processGeneration);
      return {
        providerId: "anthropic", selection: admitted, processGeneration,
        apiKeySha256: await key.hash(signal),
      };
    },
    proveQuiescence: key.proveQuiescence,
  };
  return {
    claudeOptions,
    selected: async (directory: string, inherited: Readonly<Record<string, string>>) => {
      const configDirectory = join(directory, "claude");
      await mkdir(configDirectory, { mode: 0o700 });
      return selectedClaudeEnvironment({
        inherited, configDirectory,
        credential: { kind: "api-key", apiKey: await key.borrow() },
      });
    },
  };
}
