import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { NativeFilesystemBridge, NativeFilesystemError } from "@legioncode/execution-engine/runtime/desktop/NativeFilesystemBridge";
import { requestEdit } from "@legioncode/execution-engine/runtime/engine/WorkerEdits";
import { replaceExactText } from "@legioncode/execution-engine/runtime/tools/ExactTextEdit";
import { eligibleChildPath, type createChildPolicy } from "./local-subagent-policy.js";
import { childSourceByteLimit, createChildWorkspace, safeChildSource, type ChildFilesystem } from "./local-subagent-workspace.js";
import type { LocalWorkspaceExecutionBinding } from "./local-workspace.js";
import { openWorkerStorage } from "./local-worker-storage.js";

type Permits = ReturnType<typeof createChildPolicy>["permits"];
type Storage = Awaited<ReturnType<typeof openWorkerStorage>>;
type WorkerEdit = { path: string; oldText: string; newText: string };

export interface WorkerCheckout {
  readonly filesystemRoot: string;
  readonly reader: ChildFilesystem;
  assertCurrent(): Promise<void>;
  /** Host only, after ownership, prior read and parent approval have been verified. */
  edit(input: WorkerEdit, signal: AbortSignal): Promise<void>;
  close(): Promise<void>;
}

function unavailable(): never {
  throw new NativeFilesystemError(5, "Worker checkout source unavailable");
}

// Capture actual working files, including uncommitted changes. Directory cursors
// and file contents come only from the native helper on the original grant FD.
async function capture(binding: LocalWorkspaceExecutionBinding, source: NativeFilesystemBridge,
    storage: Storage, permits: Permits, signal: AbortSignal) {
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
      for (const entry of page.entries) {
        if (--remaining < 0) throw new Error("Worker checkout entry limit exceeded");
        const directory = entry.kind === "directory";
        if (entry.unavailableReason || (!directory && entry.kind !== "file")) continue;
        if (entry.name.includes("/") || join(path, entry.name) !== entry.path) unavailable();
        if (!await permits(entry.path, directory, signal)) continue;
        if (directory) {
          await storage.create(entry.path);
          directories.push(entry.path);
          continue;
        }
        if (entry.bytes > childSourceByteLimit) continue;
        binding.assertCurrent();
        signal.throwIfAborted();
        const name = join(binding.filesystemRoot, entry.path);
        const before = await lstat(name, { bigint: true });
        if (!before.isFile() || before.nlink !== 1n) continue;
        const file = await source.readBytes({ path: entry.path, signal });
        const after = await lstat(name, { bigint: true });
        if (file.path !== entry.path || before.dev !== after.dev || before.ino !== after.ino ||
            after.nlink !== 1n || before.ctimeNs !== after.ctimeNs || file.bytes !== entry.bytes) unavailable();
        let text: string;
        try { text = decoder.decode(file.content); }
        catch (error) {
          if (error instanceof TypeError) continue; // Not UTF-8 source.
          throw error;
        }
        if (!safeChildSource(text) || !await permits(entry.path, false, signal)) continue;
        bytesLeft -= file.bytes;
        if (bytesLeft < 0) throw new Error("Worker checkout byte limit exceeded");
        await storage.create(entry.path, file.content);
      }
      cursor = page.nextCursor;
    } while (cursor);
  }
}

/** The binding authorizes host capture. Supply the child's additional policy
 * when available. A checkout grants neither Git nor command authority. */
export async function openWorkerCheckout(binding: LocalWorkspaceExecutionBinding,
    signal: AbortSignal, policy?: Permits): Promise<WorkerCheckout> {
  const host = binding.workerCheckout;
  if (!host || !binding.observeNativeExecution || (policy !== undefined && typeof policy !== "function")) unavailable();
  const stop = new AbortController();
  const lifetime = AbortSignal.any([signal, binding.signal, stop.signal]);
  lifetime.throwIfAborted();
  await binding.assertReadCurrent();
  const storage = await openWorkerStorage(host, binding.filesystemRoot, lifetime);
  const { pin } = storage;
  const permits: Permits = async (path, directory, active) => {
    active.throwIfAborted();
    return eligibleChildPath(path, directory) && (!policy || await policy(path, directory, active) === true);
  };
  async function assertCurrent() {
    lifetime.throwIfAborted();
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
      await storage.cleanup();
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
    await capture(binding, source, storage, permits, lifetime);
    await assertCurrent();
    const privateFiles = createChildWorkspace(new NativeFilesystemBridge({
      helperPath: host.helperPath, rootDirectory: pin.rootDirectory, observeExecution: pin.observeNativeExecution,
    }), async (path, directory, active) => storage.contains(path, directory) && await permits(path, directory, active));

    async function read(path: string, active: AbortSignal) {
      if (!storage.contains(path, false)) unavailable();
      await storage.check(path, false);
      const file = await privateFiles.readFile({ path, signal: active });
      await storage.check(path, false);
      await assertCurrent();
      active.throwIfAborted();
      return file;
    }
    lifetime.throwIfAborted();
    lifetime.addEventListener("abort", onAbort, { once: true });
    return {
      filesystemRoot: pin.path, assertCurrent, close,
      reader: {
        readFile: ({ path, signal }) => run(signal, active => read(path, active)),
        listDirectory: ({ path, cursor, limit, signal }) => run(signal, async active => {
          if (!storage.contains(path, true)) unavailable();
          await storage.check(path, true);
          const page = await privateFiles.listDirectory({ path, cursor, limit, signal: active });
          await storage.check(path, true);
          await assertCurrent();
          active.throwIfAborted();
          return page;
        }),
      },
      async edit(input, signal) {
        const parsed = requestEdit.parameters.safeParse(input);
        if (!parsed.success) unavailable();
        const { path, oldText, newText } = parsed.data;
        if (oldText === newText || Buffer.from(newText).toString() !== newText) unavailable();
        await run(signal, async active => {
          const { content } = await read(path, active);
          if (content.indexOf(oldText) < 0 || content.indexOf(oldText) !== content.lastIndexOf(oldText)) unavailable();
          const next = replaceExactText(content, parsed.data, { maxOutputBytes: childSourceByteLimit });
          if (!safeChildSource(next.content)) unavailable();
          await storage.replace(path, Buffer.from(next.content), active, async () => {
            if (!await permits(path, false, active)) unavailable();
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
