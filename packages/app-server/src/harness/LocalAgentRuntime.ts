import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath } from "node:fs/promises";
import { join } from "node:path";
import { PermissionProfileIdSchema, WorkerIdSchema, type HarnessSelection } from "@repo/platform-protocol";
import { resolveInstanceDirectory, type HarnessInstanceScope } from "@repo/harness-core/server";
import { AppServerOperationError } from "../server.js";
import { LocalAgentCatalog, type LocalAgentSource } from "./LocalAgentCatalog.js";
import { localAgentDrivers } from "./LocalAgentDrivers.js";
import type { LocalHarnessBootstrap } from "./LocalHarnessComposition.js";
import type { HarnessGitOptions } from "./LocalHarnessWorkspace.js";
import { createLocalSingleProcessHost } from "./LocalSingleProcessHost.js";

type Launch = Awaited<ReturnType<typeof createLocalSingleProcessHost>>;
type Host = LocalAgentSource & { storageDirectory: string; git: HarnessGitOptions };

/** The caller owns the vault and the private installation. No paths, environment or
 * key material can be selected by a chat, repository, model, or renderer. */
export function localAgentRuntime(host: Host): LocalHarnessBootstrap {
  return context => {
    const catalog = new LocalAgentCatalog(context, host);
    return {
      operations: catalog,
      async resolveBinding({ selection, thread, grant }) {
        const { instanceId, connectionId, modelId } = selection;
        const { environmentId } = context;
        const { workspaceId, userId } = thread;
        const agent = await catalog.resolve({ instanceId, connectionId, workspaceId, environmentId })
          .catch(() => { throw new AppServerOperationError(503, "server_unavailable",
            "Check the selected agent runtime and API key.", "local_harness_execution_unavailable", false); });
        const { reference, binary, harness, transport, runtimeVersion, protocolVersion, providerId } = agent;
        if (grant.version !== 2 || grant.grant.workspaceId !== workspaceId || harness !== selection.harness ||
            !agent.models.some(model => model.id === modelId)) {
          throw new AppServerOperationError(409, "conflict", "Refresh the selected agent, model and workspace.",
            "local_harness_selection_changed", false);
        }
        const writable = harness === "codex";
        const permissionProfileId = PermissionProfileIdSchema.parse(writable ? "perm_localagentedit" : "perm_localagentreview");
        const policyRevision = "local-single-process-v1";
        const scope: HarnessInstanceScope = {
          userId, workspaceId, environmentId, instanceId, connectionId, harness, transport,
          runtimeVersion, protocolVersion, authOwnerGeneration: reference.ownerGeneration,
          workspaceGrantId: createHash("sha256").update(JSON.stringify([
            workspaceId, grant.grant.grantedAt, grant.gitMetadataIdentity,
          ])).digest("hex"),
        };
        const assertAccountActive = async (actual: HarnessSelection) => {
          if (actual.policyId !== permissionProfileId || actual.policyRevision !== policyRevision ||
              actual.modelId !== modelId || actual.billingSource !== "api_key" ||
              actual.threadId !== thread.id || Object.entries(scope).some(([key, value]) =>
                actual[key as keyof HarnessInstanceScope] !== value)) throw new Error("Agent selection changed");
          await agent.assertCurrent();
        };

        let boundary: Launch | undefined;
        const drivers = await localAgentDrivers({
          scope, policy: { id: permissionProfileId, revision: policyRevision }, executable: binary.path, reference,
          acquire: signal => host.acquire(reference, signal),
          assertCurrent: agent.assertCurrent,
          assertProcess: async (pid, generation) => {
            if (!boundary) throw new Error("No agent process has been reserved");
            await boundary.assertProcess(pid, generation);
          },
          close: async (generation, timeoutMs) => boundary ? boundary.close(generation, timeoutMs) : false,
        });
        const { environment, ...options } = drivers;
        return {
          ...options, scope, providerId, permissionProfileId, policyRevision,
          ...(options.claudeOptions ? { claudeOptions: { ...options.claudeOptions, executable: binary.path } } : {}),
          workerId: WorkerIdSchema.parse("worker_localdesktop"),
          mode: writable ? "ask" : "review", billingSource: "api_key",
          prepare: context.createPrepare({ git: host.git, assertAccountActive }),
          async configureHost(command) {
            if (boundary || command.filesystemRoot !== grant.path) throw new Error("Invalid agent opening");
            await assertAccountActive(command.selection);
            await binary.assertCurrent();
            const storage = await resolveInstanceDirectory(grant.path, await realpath(host.storageDirectory));
            const directory = await mkdtemp(join(storage, "agent-"));
            const instanceDirectory = join(directory, "profile");
            const journalDirectory = join(directory, "journal");
            await mkdir(instanceDirectory, { mode: 0o700 });
            await mkdir(journalDirectory, { mode: 0o700 });
            const env = await environment(instanceDirectory);
            await agent.assertCurrent();
            boundary = await createLocalSingleProcessHost({
              harness, workspaceRoot: grant.path, instanceDirectory, journalDirectory,
              writable, executable: binary.path,
            });
            return { ...env, instanceDirectory, journalDirectory, launchPolicy: boundary.launchPolicy };
          },
        };
      },
    };
  };
}
