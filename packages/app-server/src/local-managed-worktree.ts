import { publishDelegatedWorktree, worktreeDigest, worktreeIdentity, type DelegatedWorktree } from "./local-worktree-provenance.js";
import { spawn } from "node:child_process";
import { constants, fstatSync } from "node:fs";
import { lstat, open, readFile, realpath, rename, type FileHandle } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { DefaultGitService } from "@repo/git-service";
import type { GitCommandExecutor, GitCommandExecutionResult } from "@repo/git-service/executor";
import { LocalWorkspaceGrantSchema, WorkspaceIdSchema } from "@repo/platform-protocol";
import { resolveTrustedMacGitExecutable } from "./local-mac-git-execution.js";
import type { LocalWorkspaceExecutionBinding } from "./local-workspace.js";
import { LocalWorkspaceWriterLeaseError, type LocalWorkspaceWriterLeaseOwner } from "./local-workspace-writer-lease.js";

// This request is private to the supervised Main port. The renderer supplies
// only a grant identity. Main owns the approved location and operation nonce.
export const CreateWorktree = z.object({
  type: z.literal("worktree-source"), mode: z.literal("create"), purpose: z.literal("delegate").optional(),
  workspaceId: WorkspaceIdSchema, grantedAt: LocalWorkspaceGrantSchema.shape.grantedAt,
  parent: z.string().startsWith("/").max(3700), device: z.string().regex(/^\d+$/),
  inode: z.string().regex(/^\d+$/), operationId: z.string().regex(/^[a-f0-9]{32}$/),
}).strict();

// Worktree add starts Git subprocesses. Keep the user's project-provisioning
// process group alive through close, including both output pipes.
function runGit(executable: string, cwd: string, args: readonly string[], signal: AbortSignal, timeout: number) {
  signal.throwIfAborted();
  return new Promise<GitCommandExecutionResult>((resolve, reject) => {
    const child = spawn(executable, ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false",
      "-c", "submodule.recurse=false", "-c", "checkout.workers=1", ...args], {
      cwd, detached: true, stdio: ["ignore", "pipe", "pipe"],
      env: { PATH: dirname(executable) + ":/usr/bin:/bin", HOME: "/var/empty",
        GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0",
        GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "" },
    });
    const stdout: Buffer[] = [], stderr: Buffer[] = [];
    let total = 0, stopped = false;
    const stop = () => {
      stopped = true;
      if (child.pid) try { process.kill(-child.pid, "SIGKILL"); } catch { /* Check group at close. */ }
    };
    const collect = (list: Buffer[]) => (chunk: Buffer) => {
      total += chunk.length;
      if (total > 1024 * 1024) stop();
      else list.push(chunk);
    };
    const timer = setTimeout(stop, timeout);
    signal.addEventListener("abort", stop, { once: true });
    child.stdout.on("data", collect(stdout)).on("error", stop);
    child.stderr.on("data", collect(stderr)).on("error", stop);
    child.once("error", stop);
    child.once("close", code => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      if (child.pid) {
        try { process.kill(-child.pid, 0); stop(); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") stopped = true; }
      }
      if (stopped || code === null) return reject(new Error("Worktree Git process interrupted"));
      resolve({ exitCode: code, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() });
    });
  });
}

export async function createManagedWorktree(binding: LocalWorkspaceExecutionBinding,
  request: z.infer<typeof CreateWorktree>, leases: Pick<LocalWorkspaceWriterLeaseOwner, "acquireManagedWorktreeOperation">,
  signal: AbortSignal, check: () => void) {
  const { parent, operationId } = request;
  const source = binding.filesystemRoot;
  const target = join(parent, (request.purpose === "delegate" ? "legioncode-delegate-" : "legioncode-worktree-") + operationId);
  const pending = join(parent, ".creation-pending");
  const executable = resolveTrustedMacGitExecutable();
  const pins = new Map<string, FileHandle>();
  const pin = async (path: string, directory = true) => {
    if (!pins.has(path)) pins.set(path, await open(path, constants.O_RDONLY | constants.O_NOFOLLOW |
      (directory ? constants.O_DIRECTORY : 0)));
    const held = await pins.get(path)!.stat({ bigint: true });
    const current = await lstat(path, { bigint: true });
    if (held.dev !== current.dev || held.ino !== current.ino || await realpath(path) !== path ||
        (directory ? !held.isDirectory() : !held.isFile())) throw new Error("Worktree path changed");
    return held;
  };
  let uncertain = false;
  try {
    const directory = await pin(parent);
    if (directory.dev.toString() !== request.device || directory.ino.toString() !== request.inode ||
        directory.uid !== BigInt(process.geteuid!()) || (directory.mode & 0o077n) !== 0n ||
        parent === source || parent.startsWith(source + "/")) throw new Error("Worktree parent changed");
    const root = await binding.rootDirectory.stat({ bigint: true });
    const actual = await pin(source);
    if (root.dev !== actual.dev || root.ino !== actual.ino) throw new Error("Project changed");
    const head = async () => {
      check();
      const probe = await binding.inspectWorktree?.();
      if (!probe?.headSha || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(probe.headSha) ||
          (request.purpose === "delegate" && probe.isDirty))
        throw new Error("A committed base and clean delegation source are required");
      return probe.headSha;
    };
    const operation = { workspaceId: request.workspaceId, grantedAt: request.grantedAt, operationId,
      grantGeneration: binding.generation, repositoryIdentity: binding.workspace.repositoryIdentity!, baseCommitSha: await head() };
    const lease = await leases.acquireManagedWorktreeOperation({ binding, operation }).catch(async error => {
      uncertain = !(error instanceof LocalWorkspaceWriterLeaseError &&
        await error.awaitManagedWorktreeAcquisitionQuiescence?.(operation).catch(() => false));
      throw error;
    });
    let success = false;
    let receipt: DelegatedWorktree | undefined;
    try {
      const closure = await lease.withCommonGitWriterFence(async (fence, authority) => {
        const layout = await authority.readMetadataLayout({ signal, purpose: "mutation" });
        const common = await pin(layout.commonDirectory);
        const namespace = await pin(lease.trustedFenceDirectory);
        const held = await authority.namespaceDirectory.stat({ bigint: true });
        if (namespace.dev !== held.dev || namespace.ino !== held.ino) throw new Error("Writer namespace changed");
        let targetGit: string | undefined;
        const original = fstatSync(fence.directoryFd, { bigint: true });
        if (layout.identity !== binding.metadataIdentity || common.dev !== original.dev || common.ino !== original.ino)
          throw new Error("Common Git directory changed");
        const assertCurrent = async () => {
          check();
          await fence.assertCurrent();
          for (const [path, handle] of pins) await pin(path, (await handle.stat()).isDirectory());
          fence.assertActiveAdmission();
        };
        let dispatched = false;
        const executor: GitCommandExecutor = {
          async execute(input) {
            if (input.cwd !== source && input.cwd !== target) throw new Error("Unexpected Git directory");
            if (!input.readOnlyProbe) {
              if (input.cwd !== source || dispatched || await head() !== operation.baseCommitSha)
                throw new Error("Checkout changed during creation");
              const exists = await lstat(target).then(() => true, error => {
                if (error.code !== "ENOENT") throw error;
                return false;
              });
              if (exists) throw new Error("Occupied worktree destination");
              await assertCurrent();
              const journal = await open(pending, "wx", 0o600);
              try { await journal.writeFile(JSON.stringify({ operationId, head: operation.baseCommitSha })); await journal.sync(); }
              finally { await journal.close(); }
              dispatched = true;
            }
            await assertCurrent();
            return runGit(executable, input.cwd, input.args, signal, input.timeoutMs ?? 30000);
          },
        };
        const git = new DefaultGitService(executor, {
          async withOperation(intent, consume) {
            if (intent.kind !== "create" || intent.destinationRoot !== target || intent.workspaceRoot !== source)
              throw new Error("Invalid worktree operation");
            return consume({ executor, assertCurrent, retainUnknown() { if (dispatched) uncertain = true; },
              async verifyRepositoryMetadata(paths) {
                if (paths.commonDirectory !== layout.commonDirectory) throw new Error("Unexpected Git store");
                if (paths.workspaceRoot === source) {
                  if (paths.gitDirectory !== layout.gitDirectory || paths.backlinkPath !== layout.backlinkPath)
                    throw new Error("Unexpected checkout");
                } else if (paths.workspaceRoot !== target || !dispatched) throw new Error("Unexpected worktree");
                if (paths.workspaceRoot === target) targetGit = paths.gitDirectory;
                await pin(paths.workspaceRoot);
                await pin(paths.gitDirectory);
                if (paths.backlinkRecordPath) {
                  await pin(paths.gitEntry, false);
                  await pin(paths.backlinkRecordPath, false);
                  if ((await readFile(paths.backlinkRecordPath, "utf8")).trimEnd() !== paths.gitEntry)
                    throw new Error("Worktree backlink changed");
                }
              },
            });
          },
        });
        try {
          const branchName = "legioncode/worktree-" + operationId;
          await git.createWorktree({ workspaceRoot: source, destinationRoot: target, baseCommitSha: operation.baseCommitSha,
            ...(request.purpose === "delegate" ? { delegatedSourceBranch: binding.workspace.branch } : {}),
            branchName, detached: request.purpose !== "delegate" });
          if (request.purpose === "delegate") {
            if (!targetGit || await head() !== operation.baseCommitSha) throw new Error("Delegation source changed");
            const { repositoryIdentity, ...scope } = operation;
            receipt = {
              version: 1, ...scope, branchName, sourceBranch: binding.workspace.branch,
              sourceMetadata: binding.metadataIdentity, repositoryDigest: worktreeDigest(repositoryIdentity),
              targetDigest: worktreeDigest(target), root: worktreeIdentity(await pin(target)),
              gitDirectory: worktreeIdentity(await pin(targetGit)), commonDirectory: worktreeIdentity(common),
            };
          }
          await assertCurrent();
          await rename(pending, join(parent, "." + operationId + ".json"));
          return { result: true, resourcesClosed: true };
        } catch {
          if (dispatched) uncertain = true;
          return { result: false, resourcesClosed: !uncertain };
        }
      });
      uncertain ||= closure.cleanupStatus !== "closed";
      success = closure.result;
    } finally {
      if (!await lease.release(async identity => identity === lease.operation && !uncertain)) uncertain = true;
    }
    if (success && !uncertain && receipt) {
      // No admission record until both physical writers have confirmed closure.
      uncertain = true;
      check();
      await pin(lease.trustedFenceDirectory);
      await publishDelegatedWorktree(lease.trustedFenceDirectory, receipt);
      uncertain = false;
    }
    return { success: success && !uncertain, uncertain };
  } catch {
    return { success: false, uncertain };
  } finally {
    for (const handle of pins.values()) await handle.close();
  }
}
