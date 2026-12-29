import { LocalHarnessComposition } from "@legioncode/app-server/local-harness";
import type { LocalAppServerCompositionOptions } from "@legioncode/app-server/local-process";
import type { HarnessInstanceStatus } from "@repo/platform-protocol";
import { ProviderIdSchema } from "@repo/shared-types";
import { LOCAL_CODEX_SUBSCRIPTION_CONNECTION_ID } from "../shared/desktop-api";
import type { RuntimeCredentialClient } from "./runtime-credentials";

type HostSupport = { writerOwner?: import("@legioncode/app-server/local-workspace-writer-lease").LocalWorkspaceWriterLeaseOwner; codexProbe: boolean };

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
        const needsReference = configured.some(isCodexKey);
        // Only reference metadata may cross this boundary during discovery.
        const reference = needsReference
          ? await credentials.captureRuntimeCredentialReference(ProviderIdSchema.parse("openai"))
              .catch(() => undefined)
          : undefined;
        const observedAt = new Date().toISOString();
        const instances = configured.map((instance): HarnessInstanceStatus => {
          const unavailable = (reason: string): HarnessInstanceStatus =>
            ({ ...instance, state: "unavailable", reason, observedAt });
          if (instance.harness !== "codex")
            return unavailable("Protected local execution is unavailable for this agent.");
          if (isCodexKey(instance)) {
            if (reference === undefined || (reference && reference.providerId !== "openai"))
              return unavailable("The saved OpenAI connection could not be verified.");
            if (reference?.connectionId !== instance.connectionId)
              return { ...instance, state: "reauthentication_required", observedAt,
                reason: "The selected OpenAI connection is no longer saved." };
            return unavailable("Codex cannot verify this API key against a protected app-server session.");
          }
          if (!instance.connectionId) return unavailable("A Codex connection is required.");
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

function isCodexKey(instance: HarnessInstanceStatus): boolean {
  return instance.harness === "codex" && instance.connectionId !== null &&
    instance.connectionId !== LOCAL_CODEX_SUBSCRIPTION_CONNECTION_ID;
}
