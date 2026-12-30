import { createRequire } from "node:module";
import { LocalHarnessComposition, localAgentRuntime } from "@legioncode/app-server/local-harness";
import type { LocalAppServerCompositionOptions } from "@legioncode/app-server/local-process";
import { codexRuntime } from "@repo/harness-codex/runtime";
import { ProviderIdSchema } from "@repo/shared-types";
import type { RuntimeCredentialClient } from "./runtime-credentials";

type HostSupport = {
  writerOwner?: import("@legioncode/app-server/local-workspace-writer-lease").LocalWorkspaceWriterLeaseOwner;
  git: Parameters<typeof localAgentRuntime>[0]["git"];
};

const binaries = {
  codex: "@openai/codex/" + codexRuntime.platforms["darwin-arm64"].relativeExecutablePath,
  opencode: "@opencode/cli-darwin-arm64/bin/opencode",
  claude: "@anthropic-ai/claude-agent-sdk-darwin-arm64/claude",
} as const;

/** Utility process only. Agent selection never accepts an executable, provider URL,
 * environment or key from the renderer. The native writer gate also applies to reviews. */
export function createDesktopHarnessTurns(
  credentials: RuntimeCredentialClient,
  support?: HostSupport,
): NonNullable<LocalAppServerCompositionOptions["createHarnessTurns"]> {
  return (persistence, owners) => {
    const composition = new LocalHarnessComposition(persistence, { ...owners, writerOwner: support?.writerOwner });
    if (!support?.writerOwner) {
      owners.harnessOperations.bindServices({
        async status(_params, configured) {
          return { instances: configured.map(instance => ({ ...instance,
            state: "unavailable" as const, reason: "Protected workspace access is unavailable on this host.",
            observedAt: new Date().toISOString() })) };
        },
      });
      return composition.turnService;
    }
    const loader = createRequire(import.meta.url);
    composition.bootstrap(localAgentRuntime({
      storageDirectory: owners.storageDirectory,
      git: support.git,
      executable: harness => loader.resolve(binaries[harness]).replace("/app.asar/", "/app.asar.unpacked/"),
      capture: provider => credentials.captureRuntimeCredentialReference(ProviderIdSchema.parse(provider)),
      async acquire(reference, signal) {
        const credential = await credentials.acquireRuntimeCredential(reference, signal);
        if (!credential?.apiKey || credential.connectionConfig !== undefined)
          throw new Error("A direct provider API key is required.");
        return credential.apiKey;
      },
    }));
    return composition.turnService;
  };
}
