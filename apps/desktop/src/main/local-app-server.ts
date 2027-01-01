import { DeviceSlotJournal } from "./device-slot-journal";
import { DeviceSlotChannel, type CloseSlot } from "./device-slot-channel";
import type { z } from "zod";
import { McpRuntimeClient, type Request as McpRequest } from "./mcp/runtime";
import { LocalHooksRequestSchema } from "../shared/local-hooks";
import { LocalObserverStore } from "./hooks/local-observers";
import { EntireRequestSchema } from "../shared/entire-connector";
import { manageEntire } from "./hooks/entire-settings";
import { SavedFoldersRequestSchema, ResolveWorkspaceFileSchema, replyWithWorkspaceFileTarget } from "./local-workspace-file-target";
import { TerminalLaunch } from "./terminal-profile";
import { DesktopTerminalHost } from "./desktop-terminal-host";
import { RuntimeCredentialClient, type RuntimeCredentialRequest, type RuntimeCredentialCancel } from "./runtime-credentials";
import { createDesktopNativeComposition } from "./native-runtime-composition";
import {
  runLocalAppServerProcess,
  savedMacProjectFolders,
  LocalWorktreeSourceRequestSchema,
  type LocalAppServerMessage,
  type LocalAppServerProcessControl,
  type LocalWorktreeSourceRequest,
} from "@legioncode/app-server/local-process";
import type { LocalAppServerShutdownMessage, LocalAppServerStartMessage } from "../shared/desktop-api";
import { NativeHostBrokerConfigurationSchema } from "../shared/native-host-broker-config";
import type { MessagePortMain } from "electron";
import {
  ReviewedCommitExportRequestSchema, type ReviewedCommitExportReply, type ReviewedCommitExportRequest,
} from "./local-reviewed-commit-export";

const parentPort = (
  process as NodeJS.Process & {
    parentPort?: {
      on(
        event: "message",
        listener: (event: { data: unknown; ports?: MessagePortMain[] }) => void,
      ): void;
      postMessage(message: z.infer<typeof CloseSlot> | McpRequest | LocalAppServerMessage | RuntimeCredentialRequest | RuntimeCredentialCancel): void;
    };
  }
).parentPort;
let started = false;
let processControl: LocalAppServerProcessControl | undefined;
let observers: LocalObserverStore | undefined;
let shutdownRequested = false;
let shutdownStarted = false;
let retainedKeepAlive: ReturnType<typeof setInterval> | undefined;
let activeExport: AbortController | undefined;


if (!parentPort) {
  throw new Error("Local App Server requires an Electron utility process");
}

const slotChannel = new DeviceSlotChannel(message => parentPort.postMessage(message));
let deviceSlots: DeviceSlotJournal | undefined;
const mcp = new McpRuntimeClient(message => parentPort.postMessage(message));
const runtimeCredentials = new RuntimeCredentialClient((message) => parentPort.postMessage(message));
const terminals = new DesktopTerminalHost(runtimeCredentials);
process.once("exit", () => runtimeCredentials.close());
// Queue termination during async startup. The backend installs its own persistent
// SIGTERM handler before returning the actual resource-owning control.
process.on("SIGTERM", requestShutdown);

parentPort.on("message", async ({ data, ports }) => {
  if (slotChannel.receive(data)) return;
  if (data && typeof data === "object" && "type" in data && data.type === "retry-device-closures") {
    deviceSlots?.retry();
    return;
  }
  if (mcp.handle(data) || runtimeCredentials.handleMessage(data)) return;
  if (isShutdownMessage(data)) {
    requestShutdown();
    return;
  }
  const terminal = TerminalLaunch.safeParse(data);
  if (terminal.success && ports?.length === 1) {
    const port = ports[0]!;
    const bindWorkspace = processControl?.bindWorkspaceFiles;
    if (shutdownRequested || !bindWorkspace) port.close();
    else terminals.attach(terminal.data, port, bindWorkspace);
    return;
  }
  const hooks = LocalHooksRequestSchema.safeParse(data);
  if (hooks.success && ports?.length === 1) {
    const port = ports[0]!;
    try {
      const bind = processControl?.bindWorkspaceFiles;
      port.postMessage(!shutdownRequested && observers && bind
        ? await observers.manage(hooks.data.command, bind) : null);
    } catch {
      port.postMessage(null);
    } finally {
      port.close();
    }
    return;
  }
  const connector = EntireRequestSchema.safeParse(data);
  if (connector.success && ports?.length === 1) {
    const port = ports[0]!;
    try {
      port.postMessage(await manageEntire(connector.data, shutdownRequested ? undefined : processControl?.bindWorkspaceFiles));
    } catch {
      port.postMessage("unavailable");
    } finally {
      port.close();
    }
    return;
  }
  const saved = SavedFoldersRequestSchema.safeParse(data);
  if (saved.success && ports?.length === 1) {
    const port = ports[0]!;
    try {
      if (!shutdownRequested && processControl) {
        port.postMessage(await savedMacProjectFolders(saved.data.directory, saved.data.repository));
      }
    } catch {
      // Closing without a result reports a failed lookup to the native picker.
    } finally {
      port.close();
    }
    return;
  }
  const fileTarget = ResolveWorkspaceFileSchema.safeParse(data);
  if (fileTarget.success && ports?.length === 1) {
    void replyWithWorkspaceFileTarget(fileTarget.data, ports[0]!, shutdownRequested ? undefined : processControl?.bindWorkspaceFiles);
    return;
  }
  const exportRequest = ReviewedCommitExportRequestSchema.safeParse(data);
  if (exportRequest.success && ports?.length === 1) {
    void exportReviewedCommit(exportRequest.data, ports[0]!);
    return;
  }
  const worktreeRequest = LocalWorktreeSourceRequestSchema.safeParse(data);
  if (worktreeRequest.success && ports?.length === 1) {
    void observeWorktreeSource(worktreeRequest.data, ports[0]!);
    return;
  }
  if (!isStartMessage(data)) {
    postFatal();
    requestShutdown();
    return;
  }
  if (started) {
    return;
  }
  started = true;
  try {
    const config = data.nativeHostBroker === undefined ? data : Object.freeze({
      ...data,
      nativeHostBroker: NativeHostBrokerConfigurationSchema.parse(data.nativeHostBroker),
    });
    observers = new LocalObserverStore(config.storageDirectory);
    const composition = await createDesktopNativeComposition(config, runtimeCredentials, observers, mcp);
    deviceSlots = new DeviceSlotJournal(config.storageDirectory, slotChannel);
    processControl = await runLocalAppServerProcess(parentPort, config, { ...composition, deviceSlots, workspaceTerminals: terminals });
    if (!processControl) {
      retainUnknownClosure();
      return;
    }
    process.removeListener("SIGTERM", requestShutdown);
    if (shutdownRequested) requestShutdown();
  } catch {
    retainUnknownClosure();
    requestShutdown();
  }
});

process.on("uncaughtException", () => {
  retainUnknownClosure();
  requestShutdown();
});

function requestShutdown(): void {
  shutdownRequested = true;
  activeExport?.abort();
  if (!processControl || shutdownStarted) return;
  shutdownStarted = true;
  try {
    // This call fences the actual owners synchronously, before waiting on them.
    const closed = processControl.requestShutdown();
    runtimeCredentials.close();
    void closed.catch(() => {
      // The backend retains the original owners and reports shutdown failure.
      // An observer or notification failure cannot authorize process exit.
      retainUnknownClosure();
    });
  } catch {
    retainUnknownClosure();
  }
}

async function exportReviewedCommit(request: ReviewedCommitExportRequest, port: MessagePortMain): Promise<void> {
  const reply = (message: ReviewedCommitExportReply) => {
    try { port.postMessage(message); } catch { /* The main-process caller disappeared. */ }
  };
  const exportCommit = processControl?.exportReviewedCommit;
  if (shutdownRequested || !exportCommit || activeExport) {
    reply({ ok: false });
    port.close();
    return;
  }
  const owner = new AbortController();
  activeExport = owner;
  try {
    port.once("close", () => owner.abort());
    port.start();
    const result = await exportCommit(request, owner.signal);
    if (!owner.signal.aborted) {
      // Send an owned ArrayBuffer across the utility process port.
      reply({ ok: true, ...result, pack: new Uint8Array(result.pack) });
    }
  } catch {
    if (!owner.signal.aborted) reply({ ok: false });
  } finally {
    activeExport = undefined;
    port.close();
  }
}

async function observeWorktreeSource(request: LocalWorktreeSourceRequest, port: MessagePortMain): Promise<void> {
  const owner = new AbortController();
  try {
    port.once("close", () => owner.abort());
    port.start();
    const observe = !shutdownRequested && processControl?.worktreeSource;
    const result = observe ? await observe(request, owner.signal, () => port.postMessage({ status: "sourceBound" }))
      : { status: "unavailable", outcomeUnknown: false };
    if (!owner.signal.aborted) port.postMessage(result);
  } catch {
    // Closing the delivery port does not discharge the utility's original loan.
  } finally {
    port.close();
  }
}

function retainUnknownClosure(): void {
  retainedKeepAlive ??= setInterval(() => undefined, 1_000);
  postFatal("runtime-shutdown-failed");
}

function postFatal(reason?: "runtime-shutdown-failed"): void {
  try { parentPort?.postMessage({ type: "fatal", ...(reason ? { reason } : {}) }); }
  catch { /* A lost parent notification never releases uncertain owners. */ }
}

function isShutdownMessage(message: unknown): message is LocalAppServerShutdownMessage {
  return !!message && typeof message === "object" && Object.keys(message).length === 1 &&
    (message as { type?: unknown }).type === "shutdown";
}

function isStartMessage(message: unknown): message is LocalAppServerStartMessage {
  if (!message || typeof message !== "object") {
    return false;
  }
  const value = message as Record<string, unknown>;
  return (
    value.type === "start" &&
    typeof value.credential === "string" &&
    value.credential.length >= 32 &&
    typeof value.serverVersion === "string" &&
    value.serverVersion.length > 0 &&
    typeof value.storageDirectory === "string" &&
    value.storageDirectory.startsWith("/") &&
    [value.protectedHostRoots, value.reservedStorageRoots].every(roots => roots === undefined || (
      Array.isArray(roots) && roots.length <= 32 &&
      roots.every((path: unknown) => typeof path === "string" && path.startsWith("/") && !path.includes("\0"))
    )) &&
    (value.nativeHostBroker === undefined || NativeHostBrokerConfigurationSchema.safeParse(value.nativeHostBroker).success) &&
    [value.nativeFilesystemHelperPath, value.nativeProcessHelperPath, value.nativeWriterFenceDirectory].every((path) =>
      path === undefined || (typeof path === "string" && path.startsWith("/") && !path.includes("\0")),
    )
  );
}
