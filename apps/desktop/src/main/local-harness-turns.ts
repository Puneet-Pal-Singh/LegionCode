import { LocalHarnessComposition } from "@legioncode/app-server/local-harness";
import type { LocalAppServerCompositionOptions } from "@legioncode/app-server/local-process";
import type { HarnessInstanceStatus } from "@repo/platform-protocol";
import { ProviderIdSchema } from "@repo/shared-types";
import { LOCAL_CODEX_SUBSCRIPTION_CONNECTION_ID } from "../shared/desktop-api";
import type { RuntimeCredentialClient } from "./runtime-credentials";

type HostSupport = {
  writerOwner?: import("@legioncode/app-server/local-workspace-writer-lease").LocalWorkspaceWriterLeaseOwner;
  codexProbe: boolean;
};

/** A qualified initialize/EOF probe cannot carry an interactive app-server
 * session. Keep recovery, saved review and discovery independent of launch.
 */
export function createDesktopHarnessTurns(
  credentials: RuntimeCredentialClient,
  support?: HostSupport,
): NonNullable<LocalAppServerCompositionOptions["createHarnessTurns"]> {
  return (persistence, owners) => {
    const composition = new LocalHarnessComposition(persistence, { ...owners, writerOwner: support?.writerOwner });
    owners.harnessOperations.bindServices({
      async status(_params, configured) {
        // Query each required reference once, without acquiring secret material.
        const capture = (provider: "anthropic" | "openai") =>
          configured.some(instance => keyProvider(instance) === provider)
            ? credentials.captureRuntimeCredentialReference(ProviderIdSchema.parse(provider)).catch(() => undefined)
            : undefined;
        const [anthropic, openai] = await Promise.all([capture("anthropic"), capture("openai")]);
        const observedAt = new Date().toISOString();
        const instances = configured.map((instance): HarnessInstanceStatus => {
          const unavailable = (reason: string): HarnessInstanceStatus =>
            ({ ...instance, state: "unavailable", reason, observedAt });
          if (!instance.connectionId) return unavailable("A saved account is required.");
          const provider = keyProvider(instance);
          if (provider) {
            const reference = provider === "anthropic" ? anthropic : openai;
            if (reference === undefined || (reference && reference.providerId !== provider))
              return unavailable("The saved connection could not be verified.");
            if (reference?.connectionId !== instance.connectionId)
              return { ...instance, state: "reauthentication_required", observedAt,
                reason: "The selected connection is no longer saved." };
          }
          if (instance.harness === "claude")
            return unavailable("Protected Claude Agent SDK execution is unavailable on this host.");
          if (instance.harness === "opencode")
            return unavailable("Protected OpenCode v2 server execution is unavailable on this host.");
          if (instance.harness !== "codex")
            return unavailable("Protected local execution is unavailable for this agent.");
          if (provider) return unavailable("Codex cannot verify this API key against a protected app-server session.");
          if (!support?.writerOwner) return unavailable("Protected workspace writes are unavailable on this host.");
          if (!support.codexProbe) return unavailable("The protected Codex runtime has not been qualified.");
          return unavailable("This host supports only a Codex startup probe. Protected account binding and interactive execution are unavailable.");
        });
        return { instances };
      },
    });
    return composition.turnService;
  };
}

function keyProvider(instance: HarnessInstanceStatus) {
  if (!instance.connectionId) return undefined;
  if (instance.harness === "claude") return "anthropic";
  if (instance.harness === "opencode" ||
      (instance.harness === "codex" && instance.connectionId !== LOCAL_CODEX_SUBSCRIPTION_CONNECTION_ID))
    return "openai";
  return undefined;
}
