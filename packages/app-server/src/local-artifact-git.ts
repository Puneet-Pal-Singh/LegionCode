import {
  DefaultGitService,
  assertGitObjectRetentionProfile,
} from "@repo/git-service";
import { GitServiceError } from "@repo/git-service/errors";
import {
  executeNativeIndexTransaction,
  DEFAULT_GIT_COMMAND_TIMEOUT_MS,
  type GitCommandExecutor,
  type NativeGitRefEffect,
} from "@repo/git-service/executor";
import {
  createNativeGitBinding,
  type LocalNativeGitOptions,
} from "./local-native-git.js";
import type {
  CommonGitWriterFence,
  LocalWorkspaceWriterAuthority,
  LocalWorkspaceWriterLease,
} from "./local-workspace-writer-lease.js";

export type ArtifactGitCommonBorrow = Readonly<{
  fence: CommonGitWriterFence;
  authority: LocalWorkspaceWriterAuthority;
}>;

/** Darwin artifact executor using the original held-root metadata callback,
 * writer lease and native private-index transaction. Generic commits still fail
 * the native algorithm's required immutable-source guards. */
export function createArtifactGitExecutor(
  lease: LocalWorkspaceWriterLease,
  options: LocalNativeGitOptions,
  common?: ArtifactGitCommonBorrow & {
    recordRefEffect(effect: NativeGitRefEffect): void;
  },
): GitCommandExecutor {
  const bind = createNativeGitBinding(options);
  const withAuthority: LocalWorkspaceWriterLease["withMutationAuthority"] =
    (workspaceId, operation) => common
      ? operation(common.authority)
      : lease.withMutationAuthority(workspaceId, operation);
  return {
    supportsIndexTransactions: true,
    supportsArtifactIndexGuard: true,
    execute: (input) =>
      withAuthority(
        lease.attempt.workspaceId,
        async (authority) => {
          if (
            input.cwd !== authority.filesystemRoot ||
            (input.runId !== undefined &&
              input.runId !== authority.attempt.runId) ||
            input.environment !== undefined
          )
            throw new GitServiceError(
              "git_process_containment_unavailable",
              "Artifact Git belongs to another authority or index selector",
            );
          const driver = bind(authority, common?.fence);
          if (!input.indexTransaction) return await driver.execute(input);
          const timeoutMs = input.timeoutMs ?? DEFAULT_GIT_COMMAND_TIMEOUT_MS;
          if (
            !Number.isSafeInteger(timeoutMs) ||
            timeoutMs < 1 ||
            timeoutMs > DEFAULT_GIT_COMMAND_TIMEOUT_MS
          )
            throw new GitServiceError(
              "invalid_git_input",
              "Invalid artifact publication deadline",
            );
          const deadline = performance.now() + timeoutMs;
          const remaining = () => {
            const value = Math.ceil(deadline - performance.now());
            if (value < 1)
              throw new GitServiceError(
                "git_command_failed",
                "Artifact publication exceeded its deadline",
              );
            return value;
          };
          let entered = false;
          let finalization: "published" | "aborted" | "quarantined" | undefined;
          try {
            await assertGitObjectRetentionProfile(
              {
                execute(request: Parameters<GitCommandExecutor["execute"]>[0]) {
                  if (
                    request.cwd !== input.cwd ||
                    request.runId !== authority.attempt.runId ||
                    request.environment !== undefined ||
                    request.indexTransaction !== undefined ||
                    request.stdin !== undefined
                  )
                    throw new GitServiceError(
                      "invalid_git_input",
                      "Artifact profile belongs to another authority",
                    );
                  return driver.execute({
                    args: request.args,
                    timeoutMs: request.timeoutMs,
                    signal: common?.fence.activeLifetimeSignal ?? authority.signal,
                  });
                },
              },
              {
                runId: authority.attempt.runId,
                filesystemRoot: authority.filesystemRoot,
              },
              remaining(),
            );
            const layout = await driver.verifyMutationMetadata();
            remaining();
            await authority.assertCurrent();
            const result = await driver.filesystem.withPrivateFileTransaction(
              {
                directory: ".git",
                file: "index",
                expectedIdentity: driver.metadataIdentity,
                expectedLayout: layout,
                signal: authority.settlementSignal,
                beforePublish: () => authority.assertSettlementCurrent(),
                ...(common ? {
                  commonGitFence: {
                    ...common.fence,
                    assertActiveAdmission: () => {
                      common.fence.assertActiveAdmission();
                      entered = true; // The native helper may now inherit both descriptors.
                    },
                  },
                } : {}),
              },
              async (session) => {
                entered = true;
                const result = await executeNativeIndexTransaction(
                  { ...input, timeoutMs: remaining() },
                  {
                    session,
                    get unknown() {
                      return driver.unknown;
                    },
                    assertActive: () => authority.assertCurrent(),
                    ...(common ? {
                      publication: {
                        beginSettlement: common.fence.beginSettlement,
                        recordRefEffect: common.recordRefEffect,
                      },
                    } : {}),
                    execute: (args, indexFile, stdin, timeoutMs, settling) =>
                      driver.execute({
                        args,
                        indexFile,
                        stdin,
                        timeoutMs,
                        settling,
                        signal: settling
                          ? authority.settlementSignal
                          : (common?.fence.activeLifetimeSignal ?? authority.signal),
                      }),
                  },
                );
                finalization = session.finalization;
                if (result.indexPublication === "indeterminate")
                  authority.markUnknown();
                return result;
              },
            );
            if (common && finalization !== "published" && finalization !== "aborted") {
              authority.markUnknown();
              return { ...result, indexPublication: "indeterminate" };
            }
            return result;
          } catch (error) {
            if (entered || driver.unknown) {
              authority.markUnknown();
              throw new GitServiceError(
                "git_commit_indeterminate",
                "Native transaction outcome or cleanup could not be established; do not retry automatically",
              );
            }
            if (error instanceof GitServiceError) throw error;
            return {
              exitCode: 1,
              stdout: "",
              stderr:
                error instanceof Error
                  ? error.message
                  : "Native transaction could not start",
            };
          }
        },
      ),
  };
}

export function createArtifactGitService(
  lease: LocalWorkspaceWriterLease,
  options: LocalNativeGitOptions,
  common?: ArtifactGitCommonBorrow,
): Pick<
  DefaultGitService,
  "commit" | "readConfigValue" | "probeRepository" | "getStatus"
> {
  if (!common) return new DefaultGitService(createArtifactGitExecutor(lease, options));

  let effect: NativeGitRefEffect | undefined;
  const service = new DefaultGitService(createArtifactGitExecutor(lease, options, {
    ...common,
    recordRefEffect: (receipt) => { effect = receipt; },
  }));
  let started = false;
  return {
    readConfigValue: (input) => service.readConfigValue(input),
    probeRepository: (input) => service.probeRepository(input),
    getStatus: (input) => service.getStatus(input),
    async commit(input) {
      if (started)
        throw new GitServiceError("invalid_git_input", "Artifact Git publication is single-use");
      started = true;
      try {
        return await service.commit(input);
      } catch (error) {
        if (!effect || !(error instanceof GitServiceError) || error.code !== "git_commit_indeterminate")
          throw error;
        // The canonical owner reread the new HEAD and exact branch before the
        // failed index/helper closure. This private result cannot authorize push.
        common.authority.markUnknown();
        return effect;
      }
    },
  };
}
