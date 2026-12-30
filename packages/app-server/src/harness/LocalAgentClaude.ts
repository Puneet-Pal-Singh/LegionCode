import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { HarnessSelection } from "@repo/platform-protocol";
import {
  CLAUDE_AGENT_SDK_VERSION, CLAUDE_CODE_VERSION, CLAUDE_TRANSPORT_FAMILY,
} from "@repo/harness-claude/settings";
import type { LocalAgentKey } from "./LocalAgentKey.js";

type Environment = Readonly<Record<string, string>>;

export function localClaude(key: LocalAgentKey, selectedClaudeEnvironment: (input: {
  inherited: Environment;
  configDirectory: string;
  credential: { kind: "api-key"; apiKey: string };
}) => Environment) {
  const { scope } = key;
  if (scope.transport !== CLAUDE_TRANSPORT_FAMILY || scope.runtimeVersion !== CLAUDE_CODE_VERSION ||
      scope.protocolVersion !== CLAUDE_AGENT_SDK_VERSION)
    throw new Error("Unsupported local Claude runtime");

  const claudeOptions = {
    resolveBinding: async ({ selection, processGeneration, signal }: {
      selection: HarnessSelection;
      processGeneration: string;
      signal: AbortSignal;
    }) => {
      const admitted = key.bind(selection, processGeneration);
      return {
        providerId: "anthropic" as const, selection: admitted, processGeneration,
        apiKeySha256: await key.hash(signal),
      };
    },
    assertProcess: key.protect.bind(key),
    proveQuiescence: key.proveQuiescence,
  };
  return {
    claudeOptions,
    selected: async (directory: string, inherited: Environment) => {
      const configDirectory = join(directory, "claude");
      await mkdir(configDirectory, { mode: 0o700 });
      return selectedClaudeEnvironment({
        inherited, configDirectory,
        credential: { kind: "api-key", apiKey: await key.borrow() },
      });
    },
  };
}
