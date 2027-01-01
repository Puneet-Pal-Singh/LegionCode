import { assertWorkerPermission } from "./local-worker-refusal.js";
import { runPrivateWorkerProcess, workerToolsAvailable } from "@legioncode/execution-engine/runtime/desktop/PrivateWorkerProcess";
import { resolveTrustedMacGitExecutable } from "./local-mac-git-execution.js";
import { commitWorkerBaseline, initializeWorkerGit, parseWorkerCommand } from "./local-worker-git.js";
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
  if (!executable) throw new Error("Private worker shell and Git are unavailable on this host.");
  const git: string = executable;

  const root = storage.pin.path;
  const repository = await storage.prepareRepository();
  const files = new Set(repository.paths);
  const unavailable = () => new Error("Private worker command unavailable");

  function session<T>(active: AbortSignal, operation: (
    run: (request: ReturnType<typeof parseWorkerCommand>) => ReturnType<typeof runPrivateWorkerProcess>,
    scratch: string,
  ) => Promise<T>, beforeLaunch?: () => void) {
    return repository.withScratch(async (scratch, containerFd) => {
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
          ...request, git, root, scratch: scratch.path, containerFd, signal: active,
          rootFd: storage.pin.rootDirectory.fd, scratchFd: scratch.fd, gitFd: repository.directory.fd,
        });
        await verify();
        return result;
      }, scratch.path);
    });
  }

  const probe = await session(signal, run => run({ kind: "bash", command: "printf ready" }));
  if (probe.exitCode || probe.stdout !== "ready") throw unavailable();
  // Every launch owns its own HOME, including each baseline staging batch.
  // Only init receives the empty template from its own command directory.
  await repository.verify(policy, signal);
  await session(signal, (run, template) =>
    initializeWorkerGit(root, template, args => run({ kind: "git", args })));
  await commitWorkerBaseline(repository.paths, args =>
    session(signal, run => run({ kind: "git", args })));
  await repository.verify(policy, signal);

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
