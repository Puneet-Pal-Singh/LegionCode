import { assertWorkerPermission } from "./local-worker-refusal.js";
import { runPrivateWorkerProcess, workerToolsAvailable } from "@legioncode/execution-engine/runtime/desktop/PrivateWorkerProcess";
import { resolveTrustedMacGitExecutable } from "./local-mac-git-execution.js";
import { initializeWorkerGit, parseWorkerCommand } from "./local-worker-git.js";
import type { openWorkerStorage } from "./local-worker-storage.js";

type Storage = Awaited<ReturnType<typeof openWorkerStorage>>;
type Repository = Awaited<ReturnType<Storage["prepareRepository"]>>;
type Permits = Parameters<Repository["verify"]>[0];

function trustedWorkerGit() {
  if (process.platform !== "darwin") return;
  let git: string;
  try { git = resolveTrustedMacGitExecutable(); }
  catch { return; }
  return workerToolsAvailable(git) ? git : undefined;
}

export function workerShellSupported() {
  return Boolean(trustedWorkerGit());
}

export async function openWorkerShell(storage: Storage, assertCurrent: () => Promise<void>,
    signal: AbortSignal, policy: Permits) {
  const executable = trustedWorkerGit();
  if (!executable) return;
  const git: string = executable;

  const root = storage.pin.path;
  const repository = await storage.prepareRepository();
  const files = new Set(repository.paths);
  const unavailable = () => new Error("Private worker command unavailable");

  function session<T>(active: AbortSignal, operation: (
    run: (request: ReturnType<typeof parseWorkerCommand>) => ReturnType<typeof runPrivateWorkerProcess>,
    scratch: string,
  ) => Promise<T>, beforeLaunch?: () => void) {
    return repository.withScratch(async scratch => {
      async function verify() {
        active.throwIfAborted();
        await scratch.assertCurrent();
        await repository.directory.assertCurrent();
        await assertCurrent();
        active.throwIfAborted();
      }
      return operation(async request => {
        await verify();
        beforeLaunch?.();
        const result = await runPrivateWorkerProcess({
          ...request, git, root, scratch: scratch.path, signal: active,
          rootFd: storage.pin.rootDirectory.fd, scratchFd: scratch.fd, gitFd: repository.directory.fd,
        });
        await verify();
        return result;
      }, scratch.path);
    });
  }

  await session(signal, async (run, template) => {
    const probe = await run({ kind: "bash", command: "printf ready" });
    if (probe.exitCode || probe.stdout !== "ready") throw unavailable();
    // History is a second copy of the capture. Recheck the whole manifest
    // before staging, including paths whose grants changed during capture.
    await repository.verify(policy, signal);
    await initializeWorkerGit(root, template, repository.paths, args => run({ kind: "git", args }));
    await repository.verify(policy, signal);
  });

  return async (command: string, active: AbortSignal, permits: Permits) => {
    const request = parseWorkerCommand(command, files);
    await repository.verify(permits, active);
    const result = await session(active, run => run(request), assertWorkerPermission);
    await repository.verify(permits, active);
    await assertCurrent();
    active.throwIfAborted();
    return JSON.stringify(result);
  };
}
