import type { CheckoutReservation } from "./local-worker-capacity.js";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { NativeFileNotFoundError, NativeFilesystemBridge, NativeFilesystemError } from "@legioncode/execution-engine/runtime/desktop/NativeFilesystemBridge";
import { maxWorkerTreeDepth } from "@legioncode/execution-engine/runtime/desktop/NativeWorkerRetirement";
import { requestEdit } from "@legioncode/execution-engine/runtime/engine/WorkerEdits";
import { replaceExactText } from "@legioncode/execution-engine/runtime/tools/ExactTextEdit";
import { eligibleChildPath, type createChildPolicy } from "./local-subagent-policy.js";
import { childSourceByteLimit, createChildWorkspace, safeChildSource, type ChildFilesystem } from "./local-subagent-workspace.js";
import type { LocalWorkspaceExecutionBinding } from "./local-workspace.js";
import { privateWorkerCommands } from "./local-worker-git.js";
import { openWorkerShell, workerShellSupported } from "./local-worker-shell.js";
import { WorkerActionRefused } from "./local-worker-refusal.js";
import { openWorkerStorage } from "./local-worker-storage.js";

type Permits = ReturnType<typeof createChildPolicy>["permits"];
type Storage = Awaited<ReturnType<typeof openWorkerStorage>>;
type WorkerEdit = { path: string; oldText: string; newText: string };

/** Advisory only. The checkout must still probe the launcher and pin storage. */
export function localWorkerCapabilities(enableShell: boolean) {
  return Object.freeze({
    source: "eligible-working-files",
    commands: enableShell && workerShellSupported() ? privateWorkerCommands : null,
    verification: false,
  } as const);
}

export interface WorkerCheckout {
  readonly capabilities: ReturnType<typeof localWorkerCapabilities>;
  readonly filesystemRoot: string;
  /** Host-only comparison against the captured bytes, never the edited copy. */
  parentMatchesBaseline(path: string, signal: AbortSignal, policy: Permits): Promise<boolean>;
  readonly commandAvailable: boolean;
  /** Host only. Requires independent kernel authorization for this exact command. */
  command(command: string, signal: AbortSignal): Promise<string>;
  reader(policy: Permits): ChildFilesystem;
  assertCurrent(): Promise<void>;
  /** Host only, after ownership, prior read and parent approval have been verified. */
  edit(input: WorkerEdit, signal: AbortSignal, policy: Permits): Promise<void>;
  close(): Promise<void>;
}

function unavailable(): never {
  throw new NativeFilesystemError(5, "Worker checkout source unavailable");
}

function fingerprint(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

// Capture actual working files, including uncommitted changes. Directory cursors
// and file contents come only from the native helper on the original grant FD.
async function capture(binding: LocalWorkspaceExecutionBinding, source: NativeFilesystemBridge,
    storage: Storage, permits: Permits, signal: AbortSignal) {
  const baseline = new Map<string, string>();
  const directories = ["."];
  let remaining = 50_000;
  let bytesLeft = 128 * 1024 * 1024;
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  if (!await permits(".", true, signal)) unavailable();
  for (const path of directories) {
    let cursor: string | null = null;
    do {
      signal.throwIfAborted();
      await binding.assertReadCurrent();
      const page = await source.listDirectory({ path, cursor, signal });
      if (page.path !== path || page.truncated !== Boolean(page.nextCursor) ||
          (page.truncated && (!page.entries.length || page.nextCursor === cursor))) unavailable();
      const files: string[] = [];
      for (const entry of page.entries) {
        if (--remaining < 0) throw new Error("Worker checkout entry limit exceeded");
        const directory = entry.kind === "directory";
        if (entry.unavailableReason || (!directory && entry.kind !== "file")) continue;
        if (entry.name.includes("/") || join(path, entry.name) !== entry.path) unavailable();
        // Relative paths omit the checkout root. Skip both files and
        // directories beyond the manifest limit before reading or copying.
        if (entry.path.split("/").length > maxWorkerTreeDepth) continue;
        if (!eligibleChildPath(entry.path, directory) || !await permits(entry.path, directory, signal)) continue;
        if (directory) {
          await storage.create(entry.path);
          directories.push(entry.path);
          continue;
        }
        if (entry.bytes > childSourceByteLimit) continue;
        files.push(entry.path);
      }
      for (let start = 0; start < files.length; start += 32) {
        await binding.assertReadCurrent();
        const batch = await source.readSourceBatch(files.slice(start, start + 32), signal);
        for (const [name, content] of batch) {
          let text: string;
          try { text = decoder.decode(content); }
          catch (error) {
            if (error instanceof TypeError) continue;
            throw error;
          }
          if (!safeChildSource(text, name) || !await permits(name, false, signal)) continue;
          bytesLeft -= content.length;
          if (bytesLeft < 0) throw new Error("Worker checkout byte limit exceeded");
          await storage.create(name, content);
          baseline.set(name, fingerprint(content));
        }
      }
      cursor = page.nextCursor;
    } while (cursor);
  }
  return baseline;
}

/** The binding authorizes host capture. Supply the child's additional policy
 * on every generation. A checkout grants neither Git nor command authority. */
export async function openWorkerCheckout(binding: LocalWorkspaceExecutionBinding,
    signal: AbortSignal, policy: Permits, enableShell: boolean, reservation: CheckoutReservation): Promise<WorkerCheckout> {
  const host = binding.workerCheckout;
  if (!host || !binding.observeNativeExecution || typeof policy !== "function") unavailable();
  const stop = new AbortController();
  const lifetime = AbortSignal.any([signal, binding.signal, stop.signal]);
  lifetime.throwIfAborted();
  await binding.assertReadCurrent();
  const storage = await openWorkerStorage(host, binding.filesystemRoot, lifetime, reservation, enableShell)
    .finally(() => reservation.cancel());
  let captured = false;
  const { pin } = storage;
  async function assertCurrent() {
    lifetime.throwIfAborted();
    if (storage.editFailed) unavailable();
    await binding.assertReadCurrent();
    await pin.assertPathCurrent();
  }

  // Serialize reads and publication. Stop closes admission before awaiting
  // queued operations, including any native helper already in flight.
  let tail = Promise.resolve();
  let closing: Promise<void> | undefined;
  function run<T>(request: AbortSignal, operation: (active: AbortSignal) => Promise<T>): Promise<T> {
    const active = AbortSignal.any([request, lifetime]);
    const result = tail.then(async () => {
      active.throwIfAborted();
      await assertCurrent();
      return operation(active);
    });
    tail = result.then(() => undefined, () => undefined);
    return result;
  }
  function close() {
    return closing ??= (async () => {
      lifetime.removeEventListener("abort", onAbort);
      stop.abort();
      await tail;
      await pin.close();
      await storage.cleanup(captured);
    })();
  }

  // Signal-driven release and the supervisor share the same settlement.
  // A failed cleanup stays rejected for the owner awaiting close().
  function onAbort() {
    void close().catch(() => undefined);
  }

  try {
    const source = new NativeFilesystemBridge({
      helperPath: host.helperPath, rootDirectory: binding.rootDirectory, observeExecution: binding.observeNativeExecution,
    });
    const baseline = await capture(binding, source, storage, policy, lifetime);
    await assertCurrent();
    const shell = enableShell ? await openWorkerShell(storage, assertCurrent, lifetime, policy) : undefined;
    const commandAvailable = () => !!shell && !lifetime.aborted && !storage.editFailed;
    const retired = new WeakSet<Permits>();
    let currentPolicy = policy;
    let generation = new AbortController();
    await assertCurrent();
    const bridge = new NativeFilesystemBridge({
      helperPath: host.helperPath, rootDirectory: pin.rootDirectory, observeExecution: pin.observeNativeExecution,
    });
    // Keep the snapshot across follow-ups, never the previous turn's authority.
    const bind = (permits: Permits) => createChildWorkspace(bridge,
      async (path, directory, active) => storage.contains(path, directory) && await permits(path, directory, active));

    async function read(privateFiles: ChildFilesystem, path: string, active: AbortSignal) {
      if (!storage.contains(path, false)) unavailable();
      await storage.check(path, false);
      const file = await privateFiles.readFile({ path, signal: active });
      await storage.check(path, false);
      await assertCurrent();
      active.throwIfAborted();
      return file;
    }
    async function matchesParent(path: string, active: AbortSignal, permits: Permits) {
      const expected = baseline.get(path);
      if (!expected || permits !== currentPolicy || !await permits(path, false, active)) unavailable();
      await assertCurrent();
      // Only confirmed absence at the captured parent path counts as drift.
      const file = await source.readBytes({ path, signal: active }).catch((error: unknown) => {
        if (error instanceof NativeFileNotFoundError) return null;
        throw error;
      });
      if ((file && file.path !== path) || !await permits(path, false, active)) unavailable();
      await assertCurrent();
      active.throwIfAborted();
      if (permits !== currentPolicy) unavailable();
      return file !== null && fingerprint(file.content) === expected;
    }

    lifetime.throwIfAborted();
    captured = true;
    lifetime.addEventListener("abort", onAbort, { once: true });
    return {
      filesystemRoot: pin.path, assertCurrent, close,
      parentMatchesBaseline(path, signal, permits) {
        return run(AbortSignal.any([signal, generation.signal]), active => matchesParent(path, active, permits));
      },
      get capabilities() { return localWorkerCapabilities(commandAvailable()); },
      get commandAvailable() { return commandAvailable(); },
      command(command, signal) {
        const permits = currentPolicy;
        return run(AbortSignal.any([signal, generation.signal]), async active => {
          if (!shell) throw new WorkerActionRefused("tool_unavailable_in_backend");
          return shell(command, active, permits);
        });
      },
      reader(permits) {
        if (currentPolicy !== permits) {
          if (retired.has(permits)) unavailable();
          retired.add(currentPolicy);
          generation.abort();
          generation = new AbortController();
          currentPolicy = permits;
        }
        const bound = generation.signal;
        const privateFiles = bind(permits);
        return {
          readFile: ({ path, signal }) => run(AbortSignal.any([signal, bound]), active => read(privateFiles, path, active)),
          listDirectory: ({ path, cursor, limit, signal }) => run(AbortSignal.any([signal, bound]), async active => {
            if (!storage.contains(path, true)) unavailable();
            await storage.check(path, true);
            const page = await privateFiles.listDirectory({ path, cursor, limit, signal: active });
            await storage.check(path, true);
            await assertCurrent();
            active.throwIfAborted();
            return page;
          }),
        };
      },
      async edit(input, signal, permits) {
        const parsed = requestEdit.parameters.safeParse(input);
        if (!parsed.success) throw new WorkerActionRefused("validation_failed");
        const { path, oldText, newText } = parsed.data;
        if (oldText === newText || Buffer.from(newText).toString() !== newText) throw new WorkerActionRefused("validation_failed");
        if (permits !== currentPolicy) unavailable();
        await run(AbortSignal.any([signal, generation.signal]), async active => {
          const { content } = await read(bind(permits), path, active);
          if (content.indexOf(oldText) < 0 || content.indexOf(oldText) !== content.lastIndexOf(oldText) ||
              Buffer.byteLength(content) - Buffer.byteLength(oldText) + Buffer.byteLength(newText) > childSourceByteLimit)
            throw new WorkerActionRefused("validation_failed");
          const next = replaceExactText(content, parsed.data, { maxOutputBytes: childSourceByteLimit });
          if (!safeChildSource(next.content, path)) throw new WorkerActionRefused("policy_denied");
          // A recoverable conflict must leave the captured tree and journal untouched.
          if (!await matchesParent(path, active, permits)) throw new WorkerActionRefused("conflict");
          await storage.replace(path, Buffer.from(next.content), active, async () => {
            // Staging can outlive the grant. Revalidate before private publication.
            if (permits !== currentPolicy || !await permits(path, false, active)) unavailable();
            await assertCurrent();
          });
        });
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
