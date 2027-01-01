import { prepareDesktopPrivateDirectory } from "./desktop-private-profile";
import { DEVICE_KEY_CLOUD_CHANNEL } from "../shared/device-key-cloud";
import { useDeviceKeyInCloud } from "./device-key-cloud";
import { createDesktopWorktree } from "./managed-worktree";
import { recordRunDiagnostics } from "./run-diagnostics";
import { desktopStorage } from "./desktop-storage";
import { STORAGE_CHANNEL } from "../shared/storage";
import { storageHome } from "./storage-home";
import { provisionLocalGitProject } from "@legioncode/app-server/local-project-provision";
import { publicInstructions } from "./public-instructions";
import { discoverAgentServers } from "./mcp/discovery";
import { MCP_DISCOVERY } from "../shared/mcpDiscovery";
import { macDesktopRoot, profileDirectory, selectProfile, type LocalProfile } from "./account-profile";
import type { HostedAccountSnapshot } from "../shared/hosted-account";
import { ServerStore } from "./mcp/store";
import { MCP_CONTENT, MCP_PICKER } from "../shared/mcp-content";
import { WEB_MCP_LIST } from "../shared/web-mcp";
import { MCP_CHANNEL } from "../shared/mcp";
import { PROFILE_CHANNEL, CATALOG_CHANNEL, CatalogKind, ProfileCommand } from "../shared/local-provider-profile";
import { interactiveProfile, codexProfilePaths, localProviderProfile, localProviderCatalog } from "./local-provider-profile";
import { LocalHooksCommandSchema } from "../shared/local-hooks";
import { chooseHookCommand } from "./hooks/choose-hook-command";
import { ENTIRE_CHANNEL, EntireCommandSchema } from "../shared/entire-connector";
import { DesktopBrowserHost } from "./desktop-browser-host";
import { BROWSER_COMMAND_CHANNEL } from "../shared/desktop-browser";
import { DesktopTerminalTransport } from "./desktop-terminal-transport";
import { TERMINAL_COMMAND_CHANNEL } from "../shared/desktop-terminal";
import { app, BrowserWindow, dialog, ipcMain, session, shell } from "electron";
import { execFile } from "node:child_process";
import { hostname } from "node:os";
import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  ProviderIdSchema,
  findBuiltinProvider,
  isLaunchSupportedProvider,
} from "@repo/shared-types";
import {
  AppServerResponseSchema,
  type AppServerRequest,
} from "@legioncode/app-server/protocol";
import {
  APP_SERVER_REQUEST_CHANNEL,
  BUILD_INFO_CHANNEL,
  HOSTED_HOOKS_CHANNEL,
  LOCAL_HOOKS_CHANNEL,
  ENVIRONMENT_SNAPSHOT_CHANNEL,
  ENVIRONMENT_STATUS_CHANNEL,
  ENVIRONMENT_RESTART_CHANNEL,
  WORKSPACE_PICK_CHANNEL,
  WorkspacePickRequestSchema,
  AGENT_INSTALL_GUIDE_CHANNEL, GuideAgent,
  INSTALLED_HARNESSES_CHANNEL,
  LOCAL_CODEX_CONNECTION_SAVE_CHANNEL,
  DesktopLocalCodexConnectionRequestSchema,
  CODEX_RUNTIME_PREPARE_CHANNEL,
  PROJECT_DISPLAY_PATH_CHANNEL, ProjectDisplayId, ProjectDisplayPath,
  WORKSPACE_OPEN_FILE_CHANNEL,
  DesktopOpenWorkspaceFileSchema,
  OPEN_FILE_COPY_CHANNEL,
  DesktopOpenFileCopySchema,
  type DesktopOpenFileCopyResult,
  CLOUD_THREAD_REQUESTED_CHANNEL,
  TAKE_CLOUD_THREAD_CHANNEL,
  CloudThreadTargetSchema,
  WORKSPACE_OPEN_REQUESTED_CHANNEL,
  CREDENTIAL_COMMAND_CHANNEL,
  DesktopGitHubPullRequestUrlSchema,
  DesktopCredentialCommandSchema,
  type LocalAppServerHostConfig,
} from "../shared/desktop-api";
import { createWindowOptions } from "./window-options";
import { installDesktopApplicationMenu } from "./application-menu";
import { LocalAppServerSupervisor } from "./local-app-server-supervisor";
import type { DesktopProviderCredentialStore } from "./desktop-provider-credential-store";
import { pickSavedProject } from "./mac-project-picker";
import { openProviderStore } from "./mac-provider-store";
import { listInstalledHarnesses } from "./installed-harnesses";
import { prepareLocalCodexRuntime, resolvePreparedCodexExecutable } from "./local-codex-runtime";
import { readLocalCodexSignIn } from "./local-codex-sign-in";
import { saveLocalCodexConnection } from "./local-codex-connection";
import { LocalPublicationController } from "./local-publication-controller";
import { LocalPublicationCredentials } from "./local-publication-credentials";
import { DesktopLocalPublicationCommandSchema } from "../shared/local-publication";
import { manageHostedHooks } from "./hooks/hosted-hooks";
import { DesktopHostedAccount } from "./hosted-account";
import { resolveDesktopNativeHostBrokerConfiguration } from "./native-host-broker-composition";
import { DesktopNativeHostSetup } from "./native-host-setup";
import { nativeHostInstallation, nativeSetupGuidance } from "./native-host-installation";
import { DesktopHostedAppServer } from "./hosted-app-server";
import { CANCEL_HOSTED_DRAFT, HOSTED_REQUEST_CHANNEL, HOSTED_RESPONSE_CHANNEL, type HostedRequestScope } from "../shared/hosted-request";
import { HOSTED_ACCOUNT_CHANNEL, HostedAccountCommandSchema } from "../shared/hosted-account";
import {
  assertTrustedDesktopFrame as assertTrustedFrameFacts,
  resolveDesktopAppServerRequest,
  WorkspaceSelectionTokens,
} from "./request-security";

// A launcher can close its log pipes before Electron finishes reporting an
// IPC rejection. A detached console must not interrupt runtime shutdown.
function handleConsoleError(error: NodeJS.ErrnoException) {
  if (error.code !== "EPIPE") throw error;
}
process.stdout.on("error", handleConsoleError);
process.stderr.on("error", handleConsoleError);

const preloadPath = fileURLToPath(
  new URL("../preload/index.cjs", import.meta.url),
);
// Electron otherwise derives two roots from the development package name and
// the packaged product name. Pin both before session creation and the lock.
if (process.platform === "darwin" && !app.commandLine.hasSwitch("user-data-dir")) {
  const profile = macDesktopRoot();
  prepareDesktopPrivateDirectory(profile);
  app.setPath("userData", profile);
  app.setPath("sessionData", profile);
}
const isPrimaryInstance = app.requestSingleInstanceLock();
if (!isPrimaryInstance) app.quit();
let providerCredentialStore: DesktopProviderCredentialStore | null = null;
const codexSignInReads = new Map<string, ReturnType<typeof readLocalCodexSignIn>>();
let workspaceGrantTail = Promise.resolve();
let activeProfile: (LocalProfile & { logs?: string }) | undefined;
let activeRenderer: number | undefined;
let openingProfile: Promise<HostedAccountSnapshot> | undefined;
let pendingFolder: string | undefined;
let pendingOpen = false;
let hostedAccount: DesktopHostedAccount | null = null;
let hostedAppServer: DesktopHostedAppServer | null = null;
// The shell loads bundled files. Keep a small HTTP cache for remote assets.
const diskCacheBytes = 32 * 1024 * 1024;
app.commandLine.appendSwitch("disk-cache-size", String(diskCacheBytes));
const browser = new DesktopBrowserHost();
const mcp = new ServerStore();
let retryClosuresOnReconnect = false;
const localAppServer = new LocalAppServerSupervisor(
  (request) => providerRequestHeaders(request),
  async (providerId, signal) => providerCredentialStore?.acquireRuntimeCredentialLease(providerId, signal) ?? null,
  {
    captureRuntimeCredentialReference: async (providerId, signal) => providerCredentialStore?.captureRuntimeCredentialReference(providerId, signal) ?? null,
    acquireRuntimeCredential: async (reference, signal) => providerCredentialStore?.acquireRuntimeCredentialLease(reference, signal) ?? null,
  },
  mcp,
  browser,
  async (command, signal) => {
    if (!hostedAccount || isQuitting || shutdownPromise) throw new Error("Hosted account unavailable");
    return new LocalPublicationCredentials(hostedAccount).pullRequest(command, signal);
  },
  async slot => {
    try {
      const scope = hostedAccount?.currentScope();
      if (!scope || !hostedAppServer || isQuitting || shutdownPromise) throw new Error("Cloud unavailable");
      return await hostedAppServer.closeSlot(slot, scope, app.getVersion());
    } catch (error) {
      retryClosuresOnReconnect = true;
      throw error;
    }
  },
);
const terminals = new DesktopTerminalTransport((request, port) => {
  const kind = request.agent;
  const profile = kind ? interactiveProfile(kind, !request.setup) : undefined;
  if (profile && !profile.enabled && !request.setup) throw new Error("This local agent is disabled");
  localAppServer.connectTerminal({
    request,
    profile: profile && { chrome: profile.chrome, binary: profile.binary, codexHome: profile.codexHome, grant: profile.grant, geminiHome: profile.geminiHome },
  }, port);
});
const pendingWorkspaceSelections = new WorkspaceSelectionTokens();
const expectedRendererUrls = new Map<number, string>();
const verifiedPullRequestLinks = new Map<number, Map<string, HostedRequestScope>>();
const MAX_VERIFIED_PULL_REQUEST_LINKS = 200;
let isQuitting = false;
let shutdownPromise: Promise<void> | null = null;
let desktopStartup: Promise<void> | null = null;
let nativeHostSetup: DesktopNativeHostSetup | null = null;
let localPublication: LocalPublicationController | null = null;
let resolveLocalHostConfiguration: (() => Promise<LocalAppServerHostConfig>) | null = null;
let localRuntimeRestart: Promise<void> | null = null;
let environmentGeneration = 0;
let codexPreparation: {
  controller: AbortController;
  result: ReturnType<typeof prepareLocalCodexRuntime>;
} | null = null;

async function restartLocalRuntime(): Promise<void> {
  if (localRuntimeRestart) return await localRuntimeRestart;
  const operation = Promise.resolve().then(refreshLocalRuntimeAfterStop);
  localRuntimeRestart = operation;
  try { await operation; }
  finally { if (localRuntimeRestart === operation) localRuntimeRestart = null; }
}

async function refreshLocalRuntimeAfterStop(): Promise<void> {
  if (shutdownPromise || isQuitting) throw new Error("Local runtime shutdown is pending");
  await desktopStartup?.catch(() => undefined);
  if (shutdownPromise || isQuitting || !resolveLocalHostConfiguration)
    throw new Error("Local runtime configuration is unavailable");
  environmentGeneration += 1;
  pendingWorkspaceSelections.clear();
  // Re-capture qualified configuration only after the OLD runtime closed.
  // No admitted attempt is moved to another execution policy or generation.
  await localAppServer.restart(app.getVersion(), async () => {
    if (shutdownPromise || isQuitting || !resolveLocalHostConfiguration)
      throw new Error("Local runtime shutdown is pending");
    const configuration = await resolveLocalHostConfiguration();
    if (shutdownPromise || isQuitting) throw new Error("Local runtime shutdown is pending");
    return configuration;
  });
}

function requestedWorkspace(argv: readonly string[]): string | undefined {
  // Development Electron accepts switches before the application path.
  // Only arguments after that entry point can identify a user project.
  let index = 1;
  if (!app.isPackaged) {
    while (index < argv.length) {
      const arg = argv[index++]!;
      if (arg === "--require" || arg === "-r") index++;
      else if (arg.startsWith("--app=") || !arg.startsWith("-")) break;
    }
  }
  return argv.slice(index).find(value => value.startsWith("/"));
}

function requestFolder(path?: string) {
  pendingOpen = true;
  pendingFolder = path;
  const owner = BrowserWindow.getAllWindows().find(win => win.webContents.id === activeRenderer);
  owner?.webContents.send(WORKSPACE_OPEN_REQUESTED_CHANNEL);
}

// A comparison can briefly own a hidden BrowserWindow. Never raise that
// window or use it as the parent of a setup prompt on a second launch.
function desktopWindow(): BrowserWindow | undefined {
  const windows = BrowserWindow.getAllWindows().filter(win =>
    !win.isDestroyed() && !win.webContents.isDestroyed() && expectedRendererUrls.has(win.webContents.id));
  return windows.find(win => win.webContents.id === activeRenderer) ?? windows[0];
}

function revealDesktopWindow(): void {
  if (!isPrimaryInstance || isQuitting || shutdownPromise || !app.isReady()) return;
  const window = desktopWindow();
  if (!window) return;
  if (process.platform === "darwin" && app.isHidden()) app.show();
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

// Keep only the latest navigation while sign-in replaces the bootstrap window.
// Never send the URL or target to a window before its native frame check.
function threadTarget(url: string): string | null {
  const match = /^legioncode:\/\/threads\/([a-z0-9_-]+)$/i.exec(url);
  return match ? CloudThreadTargetSchema.safeParse(match[1]).data ?? null : null;
}

function launchThread(argv: readonly string[]): string | null {
  for (const arg of argv) {
    const id = threadTarget(arg);
    if (id) return id;
  }
  return null;
}

let pendingThread = launchThread(process.argv);
function requestThread(id: string) {
  pendingThread = id;
  desktopWindow()?.webContents.send(CLOUD_THREAD_REQUESTED_CHANNEL);
}

app.on("activate", revealDesktopWindow);
app.on("open-url", (event, url) => {
  if (!isPrimaryInstance || isQuitting || shutdownPromise) return;
  const id = threadTarget(url);
  if (!id && url !== "legioncode://open") return;
  event.preventDefault();
  if (id) requestThread(id);
  revealDesktopWindow();
});
app.on("open-file", (event, path) => {
  event.preventDefault();
  requestFolder(path);
});
app.on("second-instance", (_event, argv) => {
  if (!isPrimaryInstance || isQuitting || shutdownPromise) return;
  const id = launchThread(argv);
  if (id) requestThread(id);
  else {
    const path = requestedWorkspace(argv);
    if (path) requestFolder(path);
  }
  revealDesktopWindow();
});

async function providerRequestHeaders(
  request: AppServerRequest,
): Promise<Record<string, string>> {
  if (request.method !== "provider/select") return {};
  const providerId = ProviderIdSchema.parse(request.params.providerId);
  const store = providerCredentialStore;
  if (!store) throw new Error("Protected provider credentials are unavailable");
  try {
    if (!(await store.isConnected(providerId))) {
      throw new Error("Provider credential is missing");
    }
  } catch {
    throw new Error("Provider credential is missing or unavailable");
  }
  return {
    "x-legioncode-provider-configuration": JSON.stringify({
      providerId,
      status: "present",
    }),
  };
}

function assertTrustedDesktopFrame(event: Electron.IpcMainInvokeEvent): void {
  const browserWindow = BrowserWindow.fromWebContents(event.sender);
  const expectedRendererUrl = expectedRendererUrls.get(event.sender.id);
  assertTrustedFrameFacts({
    senderFrameRoutingId: event.senderFrame?.routingId,
    mainFrameRoutingId: browserWindow ? event.sender.mainFrame.routingId : undefined,
    senderFrameUrl: event.senderFrame?.url,
    expectedRendererUrl,
    hasDesktopWindow: browserWindow !== null && expectedRendererUrl !== undefined,
  });
}

function handleNativeInvoke<T>(
  channel: string,
  handler: (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => T | Promise<T>,
): void {
  ipcMain.handle(channel, (event, ...args: unknown[]) => {
    assertTrustedDesktopFrame(event);
    if (channel !== HOSTED_ACCOUNT_CHANNEL && channel !== BUILD_INFO_CHANNEL && event.sender.id !== activeRenderer) {
      throw new Error("Sign in before opening a workspace");
    }
    return handler(event, ...args);
  });
}

handleNativeInvoke(TAKE_CLOUD_THREAD_CHANNEL, () => {
  const target = pendingThread;
  pendingThread = null;
  return target;
});

handleNativeInvoke(STORAGE_CHANNEL, async (event, value) => {
  const window = BrowserWindow.fromWebContents(event.sender);
  const profile = activeProfile;
  if (!window || !profile) throw new Error("Sign in to manage storage");
  const check = () => {
    assertTrustedDesktopFrame(event);
    if (profile !== activeProfile || event.sender.id !== activeRenderer || isQuitting || shutdownPromise)
      throw new Error("Storage session ended");
  };
  check();
  try { return await desktopStorage(profile.owner, window, value, check); }
  catch { throw new Error("Could not access LegionCode storage. Check folder permissions and space."); }
});
handleNativeInvoke(BROWSER_COMMAND_CHANNEL, async (event, command) => {
  if (isQuitting || shutdownPromise) throw new Error("Desktop is closing");
  return browser.dispatch(event, command);
});

handleNativeInvoke(TERMINAL_COMMAND_CHANNEL, (event, command) => {
  if (isQuitting || shutdownPromise) throw new Error("Desktop is closing");
  terminals.dispatch(event, command);
});

handleNativeInvoke(ENVIRONMENT_SNAPSHOT_CHANNEL, () =>
  localAppServer.getEnvironment(),
);
handleNativeInvoke(HOSTED_HOOKS_CHANNEL, async (event, value) => {
  if (!hostedAccount || isQuitting || shutdownPromise) throw new Error("Hosted connection is unavailable");
  const result = await manageHostedHooks(hostedAccount, value);
  assertTrustedDesktopFrame(event);
  return result;
});

handleNativeInvoke(CANCEL_HOSTED_DRAFT, (_event, value) => {
  hostedAppServer?.cancelDraft(value);
});

handleNativeInvoke(HOSTED_REQUEST_CHANNEL, async (event, value) => {
  if (!hostedAppServer || isQuitting || shutdownPromise) throw new Error("Hosted connection is unavailable");
  const directory = activeProfile?.logs;
  try {
    const response = await hostedAppServer.request(value, (metadata) => {
      assertTrustedDesktopFrame(event);
      event.sender.send(HOSTED_RESPONSE_CHANNEL, metadata);
    });
    recordRunDiagnostics(directory, "cloud", response.ok ? response.payload : undefined);
    if (retryClosuresOnReconnect && response.ok && response.payload.ok &&
        response.scope.accountId === activeProfile?.owner) {
      localAppServer.retryDeviceClosures();
      retryClosuresOnReconnect = false;
    }
    if (response.ok && response.payload.ok && response.payload.method === "session/pullRequests" &&
        response.payload.result.status === "available") {
      assertTrustedDesktopFrame(event);
      const links = verifiedPullRequestLinks.get(event.sender.id) ?? new Map<string, HostedRequestScope>();
      for (const pullRequest of response.payload.result.pullRequests) {
        const url = DesktopGitHubPullRequestUrlSchema.safeParse(pullRequest.url);
        if (!url.success) continue;
        links.delete(url.data);
        links.set(url.data, response.scope);
        if (links.size > MAX_VERIFIED_PULL_REQUEST_LINKS) {
          const oldest = links.keys().next().value;
          if (oldest !== undefined) links.delete(oldest);
        }
      }
      verifiedPullRequestLinks.set(event.sender.id, links);
    }
    return response;
  } catch {
    recordRunDiagnostics(directory, "cloud");
    throw new Error("Desktop hosted request was rejected");
  }
});
handleNativeInvoke(HOSTED_ACCOUNT_CHANNEL, async (event, value) => {
  const command = HostedAccountCommandSchema.parse(value);
  if (!hostedAccount || isQuitting || shutdownPromise) throw new Error("Hosted account is unavailable");
  const parent = BrowserWindow.fromWebContents(event.sender);
  if (!parent) throw new Error("Desktop window is unavailable");
  if (command.operation === "cancel-login" || command.operation === "reopen-login") {
    return hostedAccount.browserAction(command.operation);
  }
  if (openingProfile && command.operation === "delete-account") throw new Error("Account operation in progress");
  if (openingProfile) return openingProfile;
  const controller = hostedAccount;
  const operation = async (): Promise<HostedAccountSnapshot> => {
    const result = command.operation === "status" || command.operation === "resume"
      ? await controller.status(command.operation)
      : command.operation === "delete-account" ? await controller.disconnect(command)
      : command.operation === "disconnect" ? await controller.disconnect()
      : await controller.connect(parent, command.operation);
    const account = result.state === "signed_in" || result.state === "offline" ? result.account : undefined;
    if (result.state === "sign_out_failed") return result;
    if (activeProfile && account?.id !== activeProfile.owner) {
      // Terminate all old native handles and renderer state before another account can enter.
      activeRenderer = undefined;
      parent.hide();
      // Relaunch must not replay the previous account's launch URL.
      app.relaunch({ args: process.argv.slice(1).filter(arg => !threadTarget(arg)) });
      app.quit();
      return { target: result.target, generation: result.generation, state: "signed_out" };
    }
    if (activeProfile && result.state === "signed_in") localAppServer.retryDeviceClosures();
    if (!account || activeProfile) return { ...result, pendingOpen };
    const profile = await selectProfile(parent, account);
    if (!profile) return controller.disconnect();
    if (parent.isDestroyed() || isQuitting || shutdownPromise) throw new Error("Desktop is closing");
    // Storage failures must never lock people out of their existing account.
    const home = await storageHome(profile.owner).catch(() => undefined);
    if (!home) console.warn("LegionCode home unavailable. Check Storage settings.");
    const providers = await openProviderStore(parent, profile, result.state === "signed_in");
    if (parent.isDestroyed() || isQuitting || shutdownPromise) throw new Error("Desktop is closing");
    await startLocalProfile(controller, providers, home);
    activeProfile = { ...profile, logs: home?.paths.logs };
    installMenu();
    createWindow(profile);
    parent.destroy();
    return { target: result.target, generation: result.generation, state: "connecting" };
  };
  openingProfile = operation().finally(() => { openingProfile = undefined; });
  return openingProfile;
});
handleNativeInvoke(ENVIRONMENT_RESTART_CHANNEL, async () => {
  if (nativeHostSetup?.running) throw new Error("Local execution setup is still running");
  await restartLocalRuntime();
});
async function openDesktopFile(path: string, target: "finder" | "vscode") {
  if (target === "finder") shell.showItemInFolder(path);
  else await shell.openExternal(`vscode://file${pathToFileURL(path).pathname}`);
}

// The project hover card may display the granted folder. Never accept a path from the renderer.
handleNativeInvoke(PROJECT_DISPLAY_PATH_CHANNEL, async (event, value) => {
  const workspaceId = ProjectDisplayId.parse(value);
  const folder = await localAppServer.resolveWorkspaceFile({ workspaceId, path: "." });
  assertTrustedDesktopFrame(event);
  if (isQuitting || shutdownPromise || event.sender.id !== activeRenderer) throw new Error("Project unavailable");
  return ProjectDisplayPath.parse(folder);
});

handleNativeInvoke(WORKSPACE_OPEN_FILE_CHANNEL, async (event, value) => {
  const { target, ...file } = DesktopOpenWorkspaceFileSchema.parse(value);
  if (isQuitting || shutdownPromise) throw new Error("Desktop is closing");
  const path = await localAppServer.resolveWorkspaceFile(file);
  assertTrustedDesktopFrame(event);
  if (isQuitting || shutdownPromise) throw new Error("Desktop is closing");
  if (target === "finder" && file.path === ".") {
    if (await shell.openPath(path)) throw new Error("Could not open project folder");
  } else await openDesktopFile(path, target);
});

handleNativeInvoke<DesktopOpenFileCopyResult>(OPEN_FILE_COPY_CHANNEL, async (event, value) => {
  const { name, content, target } = DesktopOpenFileCopySchema.parse(value);
  const parent = BrowserWindow.fromWebContents(event.sender);
  const generation = environmentGeneration;
  const assertCurrent = () => {
    assertTrustedDesktopFrame(event);
    if (!parent || parent.isDestroyed() || isQuitting || shutdownPromise ||
        generation !== environmentGeneration || event.sender.id !== activeRenderer)
      throw new Error("File export was interrupted");
  };
  if (!parent) throw new Error("Desktop window is unavailable");
  assertCurrent();
  const extension = /\.mdx?$/iu.test(name) ? "md" : "txt";
  const stem = name.replace(/\.(?:mdx?|txt)$/iu, "").replace(/[^a-z0-9_-]+/giu, "-")
    .replace(/^-+|-+$/gu, "").slice(0, 96) || "preview";
  const result = await dialog.showSaveDialog(parent, {
    title: "Save a copy of the displayed text",
    defaultPath: join(app.getPath("documents"), `${stem}-copy.${extension}`),
    buttonLabel: target === "vscode" ? "Save and Open in VS Code" : "Save and Show in Finder",
    filters: [{ name: "Plain text or Markdown", extensions: [extension, extension === "md" ? "txt" : "md"] }],
  });
  if (result.canceled || !result.filePath) return "cancelled";
  assertCurrent();
  const path = result.filePath;
  const filename = basename(path);
  // Native filters are advisory. Reject executable extensions, hidden files,
  // device names and alternate streams even after a manual rename.
  if (!isAbsolute(path) || /^[\\/]{2}/u.test(path) ||
      !/^[\p{L}\p{N}_-][\p{L}\p{M}\p{N} ._()-]*\.(?:md|txt)$/iu.test(filename) ||
      /^(?:con|nul|aux|prn|com\p{N}|lpt\p{N}) *\./iu.test(filename)) return "invalid-name";
  try {
    await writeFile(path, content, { flag: "wx", mode: 0o600, encoding: "utf8" });
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EEXIST" ? "exists" : "save-failed";
  }
  assertCurrent();
  try {
    await openDesktopFile(path, target);
    return "opened";
  } catch {
    return "open-failed";
  }
});
handleNativeInvoke(WORKSPACE_PICK_CHANNEL, async (event, value) => {
  const request = WorkspacePickRequestSchema.default("open-folder").parse(value);
  const requestGeneration = environmentGeneration;
  const assertCurrent = () => {
    assertTrustedDesktopFrame(event);
    if (isQuitting || shutdownPromise || requestGeneration !== environmentGeneration) {
      throw new Error("Workspace selection was interrupted");
    }
  };
  const parent = BrowserWindow.fromWebContents(event.sender);
  if (!parent) throw new Error("Desktop window is unavailable");
  let path: string;
  if (request === "open-folder") {
    const requested = pendingFolder;
    pendingFolder = undefined;
    pendingOpen = false;
    const result = requested && statSync(requested).isDirectory()
      ? { canceled: (await dialog.showMessageBox(parent, {
          message: "Open this folder in LegionCode?", detail: requested, buttons: ["Open", "Cancel"], cancelId: 1,
        })).response !== 0, filePaths: [requested] }
      : await dialog.showOpenDialog(parent, {
      properties: ["openDirectory"],
      title: "Choose a local project folder",
      buttonLabel: "Open project",
    });
    assertCurrent();
    if (result.canceled || !result.filePaths[0]) return null;
    path = result.filePaths[0];
  } else if (request.mode === "open-repository") {
    const profile = activeProfile;
    if (!profile) throw new Error("Sign in to open a saved project");
    const selected = await pickSavedProject(parent, profile, request.repository, localAppServer, assertCurrent);
    assertCurrent();
    if (!selected || activeProfile !== profile) return null;
    path = selected;
  } else if (request.mode === "managed-worktree") {
    const profile = activeProfile;
    if (!profile) throw new Error("Sign in to create a worktree");
    const selected = await withCurrentWorkspace(() =>
      createDesktopWorktree(parent, profile.owner, request, localAppServer, assertCurrent));
    assertCurrent();
    if (!selected) return null;
    path = selected;
  } else {
    const source = request.mode === "new-project"
      ? { kind: "new" as const }
      : { kind: "clone" as const, url: request.url };
    const suggestedName = request.mode === "new-project" ? request.name : (
      basename(new URL(request.url).pathname).replace(/\.git$/i, "")
        .replace(/[^a-z0-9._-]+/gi, "-").replace(/^\.+/, "").slice(0, 120) || "Cloned project"
    );
    const result = await dialog.showSaveDialog(parent, {
      title: source.kind === "new" ? "Create Git project" : "Clone Git project",
      defaultPath: join(app.getPath("documents"), suggestedName),
      buttonLabel: source.kind === "new" ? "Create project" : "Clone here",
      properties: ["createDirectory"],
    });
    assertCurrent();
    if (result.canceled || !result.filePath) return null;
    const configuration = await resolveLocalHostConfiguration?.();
    if (!configuration) throw new Error("The local project environment is unavailable");
    assertCurrent();
    path = await provisionLocalGitProject({
      source,
      selectedPath: result.filePath,
      protectedHostRoots: [...configuration.protectedHostRoots, ...(configuration.reservedStorageRoots ?? [])],
    });
    assertCurrent();
  }
  const selectionToken = randomBytes(32).toString("base64url");
  pendingWorkspaceSelections.issue(
    selectionToken,
    { path, expectedRepository: request !== "open-folder" && request.mode === "open-repository" ? request.repository : undefined },
    event.sender.id,
    Date.now() + 5 * 60 * 1_000,
  );
  return { selectionToken, displayName: basename(path) };
});
handleNativeInvoke(MCP_PICKER, (_event, request) => {
  if (isQuitting || shutdownPromise) throw new Error("Desktop is closing");
  return mcp.picker(request);
});
handleNativeInvoke(MCP_CONTENT, (_event, request) => {
  if (isQuitting || shutdownPromise) throw new Error("Desktop is closing");
  return mcp.content(request);
});
handleNativeInvoke(WEB_MCP_LIST, (event, discover) => browser.listWebMcp(event.sender.id, discover === true));
handleNativeInvoke("desktop:public-instructions", (_event, url) => {
  if (isQuitting || shutdownPromise) throw new Error("Desktop is closing");
  return publicInstructions(url);
});
handleNativeInvoke(MCP_DISCOVERY, () => {
  if (isQuitting || shutdownPromise) throw new Error("Desktop is closing");
  return discoverAgentServers();
});
handleNativeInvoke(MCP_CHANNEL, (_event, command) => {
  if (isQuitting || shutdownPromise) throw new Error("Desktop is closing");
  return mcp.manage(command);
});
handleNativeInvoke(PROFILE_CHANNEL, (_event, kind, command) => localProviderProfile(CatalogKind.parse(kind), ProfileCommand.parse(command), providerCredentialStore));
handleNativeInvoke(CATALOG_CHANNEL, (_event, kind) => localProviderCatalog(CatalogKind.parse(kind), providerCredentialStore));
handleNativeInvoke(AGENT_INSTALL_GUIDE_CHANNEL, (_event, input, page) => {
  const kind = GuideAgent.parse(input);
  if (page === "keys") return shell.openExternal({
    codex: "https://platform.openai.com/api-keys",
    claude: "https://platform.claude.com/settings/keys",
    antigravity: "https://aistudio.google.com/apikey",
    opencode: "https://opencode.ai/docs/cli/providers/",
  }[kind]);
  const guides = {
    codex: "https://developers.openai.com/codex/cli/",
    claude: "https://code.claude.com/docs/en/setup",
    opencode: "https://opencode.ai/docs/",
    antigravity: "https://antigravity.google/docs/cli/getting-started",
  };
  return shell.openExternal(guides[kind]);
});
handleNativeInvoke(INSTALLED_HARNESSES_CHANNEL, () =>
  listInstalledHarnesses(app.getPath("home"), {
    codex: interactiveProfile("codex").binary, opencode: interactiveProfile("opencode").binary,
    claude: interactiveProfile("claude").binary, antigravity: interactiveProfile("antigravity").binary,
  }),
);

function readVerifiedCodexSignIn() {
  if (isQuitting || shutdownPromise) throw new Error("Cannot check Codex sign-in during shutdown");
  const { binary, profileHome } = codexProfilePaths();
  const key = JSON.stringify([binary, profileHome]);
  const pending = codexSignInReads.get(key);
  if (pending) return pending;
  const read = readLocalCodexSignIn(app.getPath("home"), profileDirectory(), binary, profileHome)
    .finally(() => codexSignInReads.delete(key));
  codexSignInReads.set(key, read);
  return read;
}

// The verified save must see the same grant through SQLite setup. Desktop
// grant mutations share this queue, while the independent CLI read stays outside it.
function withCurrentWorkspace<T>(operation: () => Promise<T>): Promise<T> {
  const result = workspaceGrantTail.then(operation);
  workspaceGrantTail = result.then(() => undefined, () => undefined);
  return result;
}

handleNativeInvoke(LOCAL_CODEX_CONNECTION_SAVE_CHANNEL, async (event, input) => {
  const scope = DesktopLocalCodexConnectionRequestSchema.parse(input);
  if (process.platform !== "darwin") return { state: "unavailable" } as const;
  const generation = environmentGeneration;
  const profileKey = JSON.stringify(codexProfilePaths());
  const result = await saveLocalCodexConnection(scope, {
    request: (request) => localAppServer.request(request),
    readSignIn: readVerifiedCodexSignIn,
    isCurrent: () => {
      assertTrustedDesktopFrame(event);
      return profileKey === JSON.stringify(codexProfilePaths()) && !isQuitting && !shutdownPromise && generation === environmentGeneration &&
        localAppServer.getEnvironment().status === "ready";
    },
    withCurrentWorkspace,
  });
  assertTrustedDesktopFrame(event);
  if (isQuitting || shutdownPromise || generation !== environmentGeneration)
    return { state: "workspace_changed" } as const;
  return result;
});

handleNativeInvoke(LOCAL_HOOKS_CHANNEL, async (event, value) => {
  const command = LocalHooksCommandSchema.parse(value);
  const generation = environmentGeneration;
  const assertCurrent = () => {
    assertTrustedDesktopFrame(event);
    if (isQuitting || shutdownPromise || generation !== environmentGeneration)
      throw new Error("Local hook settings are unavailable.");
  };
  assertCurrent();
  const parent = BrowserWindow.fromWebContents(event.sender);
  if (!parent) throw new Error("Desktop window is unavailable.");
  const result = command.operation === "choose-command"
    ? await chooseHookCommand(command, parent, localAppServer, assertCurrent, withCurrentWorkspace)
    : await localAppServer.localHooks(command);
  assertCurrent();
  return result;
});

handleNativeInvoke(ENTIRE_CHANNEL, async (event, value) => {
  const command = EntireCommandSchema.parse(value);
  if (command.operation === "install") {
    const { response } = await dialog.showMessageBox({
      type: "question", buttons: ["Cancel", "Install connector"], defaultId: 0, cancelId: 0,
      message: "Install the LegionCode connector for Entire?",
      detail: "Adds entire-agent-legioncode to ~/.local/bin. You choose which repositories to enable with the Entire CLI.",
    });
    assertTrustedDesktopFrame(event);
    if (response !== 1) return localAppServer.entire({ ...command, operation: "status" });
  }
  return localAppServer.entire(command);
});

handleNativeInvoke(CODEX_RUNTIME_PREPARE_CHANNEL, async (event) => {
  if (shutdownPromise || isQuitting) throw new Error("Desktop is closing");
  if (!codexPreparation) {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(180_000)]);
    const result = prepareLocalCodexRuntime(profileDirectory(), signal)
      .finally(() => { codexPreparation = null; });
    codexPreparation = { controller, result };
  }
  const prepared = await codexPreparation.result;
  assertTrustedDesktopFrame(event);
  return prepared;
});
let deviceKeyCopyPending = false;
handleNativeInvoke(DEVICE_KEY_CLOUD_CHANNEL, async (event, value) => {
  const store = providerCredentialStore;
  const server = hostedAppServer;
  const parent = BrowserWindow.fromWebContents(event.sender);
  if (!store || !server || !parent?.isFocused() || deviceKeyCopyPending) throw new Error("Device key copy unavailable");
  deviceKeyCopyPending = true;
  try {
    return await useDeviceKeyInCloud(value, store, server, owner => {
      assertTrustedDesktopFrame(event);
      if (event.sender.id !== activeRenderer || isQuitting || shutdownPromise || store !== providerCredentialStore ||
          server !== hostedAppServer || activeProfile?.owner !== owner) throw new Error("Profile changed");
    });
  } catch {
    // Never send a validation error or a provider response containing key material across IPC.
    throw new Error("Could not confirm the Cloud key. Refresh Providers before trying again.");
  } finally {
    deviceKeyCopyPending = false;
  }
});
handleNativeInvoke(CREDENTIAL_COMMAND_CHANNEL, async (event, value) => {
  const parsedCommand = DesktopCredentialCommandSchema.safeParse(value);
  if (!parsedCommand.success) throw new Error("Provider credential request was rejected");
  const command = parsedCommand.data;
  if (command.operation === "codex-sign-in-status") {
    const codexSignIn = await readVerifiedCodexSignIn();
    assertTrustedDesktopFrame(event);
    return { codexSignIn };
  }
  if (!providerCredentialStore) throw new Error("Protected provider credentials are unavailable");
  if (command.operation === "save") {
    const request = command.request;
    const provider = findBuiltinProvider(request.providerId);
    if (!provider || !isLaunchSupportedProvider(provider) || !provider.authModes.includes("api_key")) {
      throw new Error("Provider is not available in this Desktop build");
    }
    await providerCredentialStore.setCredential(request.providerId, request.apiKey, request.config);
    return { ok: true } as const;
  }
  if (command.operation === "delete" || command.operation === "status") {
    if (command.operation === "delete") {
      await providerCredentialStore.deleteCredential(command.providerId);
      return { ok: true } as const;
    }
    return { providerId: command.providerId, status: await providerCredentialStore.status(command.providerId) };
  }
  if (command.operation === "list" && Object.keys(command).length === 1) {
    const providerIds = await providerCredentialStore.listConnectedProviders();
    return providerIds.map((providerId) => ({ providerId, status: "present" as const }));
  }
  throw new Error("Provider credential request was rejected");
});
handleNativeInvoke(APP_SERVER_REQUEST_CHANNEL, async (event, value) => {
  const publication = DesktopLocalPublicationCommandSchema.safeParse(value);
  if (publication.success) {
    const sender = event.sender;
    const window = BrowserWindow.fromWebContents(sender);
    const rendererUrl = expectedRendererUrls.get(sender.id);
    if (!localPublication || !window || !rendererUrl || isQuitting || shutdownPromise) {
      return { status: "unavailable" } as const;
    }
    return await localPublication.request(publication.data, window, () =>
      !isQuitting && !shutdownPromise && !window.isDestroyed() &&
      !sender.isDestroyed() && sender.getURL() === rendererUrl);
  }
  let request: AppServerRequest;
  try {
    request = resolveDesktopAppServerRequest(
      value,
      event.sender.id,
      pendingWorkspaceSelections,
    );
  } catch {
    throw new Error("Desktop App Server request was rejected");
  }

  const directory = activeProfile?.logs;
  try {
    const dispatch = () => {
      assertTrustedDesktopFrame(event);
      return localAppServer.request(request);
    };
    const mutatesWorkspaceGrant = request.method === "workspace/grant" ||
      request.method === "workspace/selectGrant" || request.method === "workspace/revoke" ||
      request.method === "workspace/forgetLocalProject";
    const response = AppServerResponseSchema.parse(
      await (mutatesWorkspaceGrant ? withCurrentWorkspace(dispatch) : dispatch()),
    );
    if (response.method !== request.method) {
      throw new Error("Response method did not match request");
    }
    recordRunDiagnostics(directory, "local", response);
    return response;
  } catch {
    recordRunDiagnostics(directory, "local");
    throw new Error("Local App Server request failed");
  }
});

function createWindow(profile?: LocalProfile): void {
  const options = createWindowOptions(preloadPath);
  const partition = profile ? profile.partition : "welcome";
  const window = new BrowserWindow({ ...options, webPreferences: { ...options.webPreferences, partition } });
  if (profile) activeRenderer = window.webContents.id;
  const webContents = window.webContents;
  const developmentUrl = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL;
  let rendererUrl: string;

  if (developmentUrl) {
    const url = new URL(developmentUrl);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") ||
      url.username ||
      url.password
    ) {
      throw new Error("Desktop development renderer must run on loopback");
    }
    rendererUrl = url.toString();
  } else {
    rendererUrl = new URL("../renderer/index.html", import.meta.url).toString();
  }

  expectedRendererUrls.set(webContents.id, rendererUrl);
  webContents.setWindowOpenHandler(({ url, postBody }) => {
    if (!postBody && webContents.getURL() === rendererUrl && [
      "https://legioncode.dev/terms/", "https://legioncode.dev/privacy/", "https://legioncode.dev/docs/",
      "https://legioncode.dev/cloud/?access=pending", "https://github.com/Puneet-Pal-Singh/LegionCode/issues",
      "https://github.com/Puneet-Pal-Singh/LegionCode/releases",
    ].includes(url)) {
      void shell.openExternal(url);
      return { action: "deny" };
    }
    const scope = verifiedPullRequestLinks.get(webContents.id)?.get(url);
    const account = hostedAccount;
    if (scope && account && !postBody && !isQuitting && !shutdownPromise &&
        webContents.getURL() === rendererUrl) {
      // Only a previously verified PR from the same signed-in account can leave this window.
      void Promise.resolve().then(() => account.run(scope, async () => {
        if (webContents.isDestroyed() || webContents.getURL() !== rendererUrl || isQuitting || shutdownPromise ||
            verifiedPullRequestLinks.get(webContents.id)?.get(url) !== scope) return;
        await shell.openExternal(url);
      })).catch(() => undefined);
    }
    return { action: "deny" };
  });
  webContents.on("will-navigate", (event, targetUrl) => {
    if (targetUrl !== rendererUrl) event.preventDefault();
  });
  const senderId = webContents.id;
  const closeWindowTools = () => {
    terminals.closeForSender(senderId);
    browser.closeForSender(senderId);
  };
  webContents.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) closeWindowTools();
  });
  webContents.on("render-process-gone", closeWindowTools);
  webContents.once("destroyed", closeWindowTools);
  window.once("closed", () => {
    expectedRendererUrls.delete(senderId);
    verifiedPullRequestLinks.delete(senderId);
    pendingWorkspaceSelections.clearForSender(senderId);
  });
  window.once("ready-to-show", () => {
    if (!isQuitting && !shutdownPromise) window.show();
  });
  void window.loadURL(rendererUrl);
}

function getMachineName(): Promise<string> {
  const fallback = hostname().trim().slice(0, 255) || "This computer";
  if (process.platform !== "darwin") return Promise.resolve(fallback);
  return new Promise((resolve) => {
    execFile("/usr/sbin/scutil", ["--get", "ComputerName"], { timeout: 1500, maxBuffer: 4096 },
      (error, stdout) => resolve(error ? fallback : stdout.trim().slice(0, 255) || fallback));
  });
}

const machineName = getMachineName();
handleNativeInvoke(BUILD_INFO_CHANNEL, async () => ({
  version: app.getVersion(),
  platform: process.platform,
  arch: process.arch,
  packaged: app.isPackaged,
  machineName: await machineName,
}));

function nativeBundlePath(): string | undefined {
  return app.isPackaged ? realpathSync(join(process.resourcesPath, "..", "..")) : undefined;
}

async function setupLocalExecution(): Promise<void> {
  if (nativeHostSetup) return nativeHostSetup.run();
  const installation = await nativeHostInstallation(nativeBundlePath());
  const detail = nativeSetupGuidance(installation, app.isPackaged)
    ?? (activeProfile ? "Check the bundled Native helpers and permissions on the local workspace writer directory."
      : "Sign in and open a local profile before starting setup.");
  if (!isQuitting && !shutdownPromise)
    await dialog.showMessageBox({ type: "info", title: "Local execution", message: "Set up local execution", detail });
}

function installMenu() {
  installDesktopApplicationMenu(() => {
    const window = BrowserWindow.getFocusedWindow();
    if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return;
    const expectedRendererUrl = expectedRendererUrls.get(window.webContents.id);
    if (!expectedRendererUrl || window.webContents.getURL() !== expectedRendererUrl) return;
    requestFolder();
  }, process.platform === "darwin" ? () => {
    void setupLocalExecution().catch((error: unknown) => {
      if (!isQuitting && !shutdownPromise) dialog.showErrorBox("Local execution setup incomplete",
        error instanceof Error ? error.message : "Local execution setup could not complete.");
    });
  } : undefined);
}

async function startLocalProfile(hostedAccount: DesktopHostedAccount, providers: DesktopProviderCredentialStore, home?: Awaited<ReturnType<typeof storageHome>>) {
  localPublication = new LocalPublicationController(
    profileDirectory(), localAppServer, new LocalPublicationCredentials(hostedAccount),
  );
  providerCredentialStore = providers;
  // Older installs can exceed the new budget. Trim only disposable Chromium
  // caches, off the launch path. Cookies and browser storage stay intact.
  const rendererSession = session.defaultSession;
  void rendererSession.getCacheSize().then(async (size) => {
    if (size <= diskCacheBytes * 2 || isQuitting) return;
    await Promise.all([
      rendererSession.clearCache(),
      rendererSession.clearCodeCaches({ urls: [] }),
    ]);
  }).catch(() => console.warn("Could not trim desktop renderer caches"));
  const appData = realpathSync(app.getPath("appData"));
  let nativeWriterFenceDirectory: string | undefined;
  if (process.platform === "darwin") {
    try {
      const directory = join(appData, "LegionCode", "native-workspace-writers-v1");
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      const identity = lstatSync(directory);
      if (identity.isDirectory() && !identity.isSymbolicLink() &&
          (identity.mode & 0o777) === 0o700 && identity.uid === process.getuid?.() &&
          realpathSync(directory) === directory) nativeWriterFenceDirectory = directory;
    } catch { /* An unavailable host namespace leaves captured execution unconfigured. */ }
  }
  const reservedStorageRoots = Object.entries(home?.paths ?? {})
    .filter(([area]) => area !== "worktrees").map(([, path]) => dirname(path));
  const protectedHostRoots = [
    appData,
    app.getPath("userData"), app.getAppPath(), process.resourcesPath,
    fileURLToPath(new URL(".", import.meta.url)),
  ].map((path) => realpathSync(path));
  const resolveHelper = (name: string): string | undefined => {
    const candidate = app.isPackaged
      ? join(process.resourcesPath, "native", name)
      : join(app.getAppPath(), "native-bin", name);
    try {
      const helperPath = realpathSync(candidate);
      if (statSync(helperPath).isFile()) return helperPath;
    } catch { /* Missing packaged helper keeps native queries unavailable. */ }
    return undefined;
  };
  const nativeFilesystemHelperPath = resolveHelper("legioncode-fs-helper");
  const nativeProcessHelperPath = resolveHelper("legioncode-process-helper");
  const bridgePath = resolveHelper("legioncode-host-broker");
  const inspectorPath = resolveHelper("legioncode-native-installer");
  const bundlePath = process.platform === "darwin" ? nativeBundlePath() : undefined;
  resolveLocalHostConfiguration = async () => {
    const nativeHostBroker = bundlePath && await nativeHostInstallation(bundlePath) === "configured"
      ? await resolveDesktopNativeHostBrokerConfiguration(bridgePath)
      : undefined;
    return {
      protectedHostRoots: [...new Set(protectedHostRoots)], reservedStorageRoots, nativeWriterFenceDirectory,
      nativeFilesystemHelperPath, nativeProcessHelperPath,
      ...(nativeHostBroker === undefined ? {} : { nativeHostBroker }),
    };
  };
  if (bundlePath && bridgePath && inspectorPath && nativeWriterFenceDirectory) {
    nativeHostSetup = new DesktopNativeHostSetup({
      bundlePath,
      bridgePath, inspectorPath, namespacePath: nativeWriterFenceDirectory,
      resolvePreparedCodex: () => resolvePreparedCodexExecutable(profileDirectory()),
      getWindow: desktopWindow,
      canContinue: () => !isQuitting && !shutdownPromise && !localRuntimeRestart,
      stopLocalRuntime: async () => {
        await desktopStartup;
        if (isQuitting || shutdownPromise) throw new Error("Local runtime shutdown is pending");
        await localAppServer.stop();
      },
      refreshLocalRuntime: restartLocalRuntime,
    });
  }
  const hostConfiguration = await resolveLocalHostConfiguration();
  if (isQuitting || shutdownPromise) return;
  await localAppServer.start(app.getVersion(), profileDirectory(), hostConfiguration);
}

desktopStartup = app.whenReady().then(async () => {
  if (!isPrimaryInstance) return;
  hostedAccount = new DesktopHostedAccount();
  hostedAppServer = new DesktopHostedAppServer(hostedAccount);
  const folder = requestedWorkspace(process.argv);
  if (folder && !pendingThread && !pendingOpen) requestFolder(folder);
  createWindow();
  installMenu();
});
void desktopStartup.catch(() => {
  if (!isQuitting && !shutdownPromise) dialog.showErrorBox(
    "Local runtime unavailable", "LegionCode could not initialize its local runtime. Check local setup and try restarting it.",
  );
});

localAppServer.subscribe((snapshot) => {
  if (snapshot.status !== "ready") {
    environmentGeneration += 1;
    pendingWorkspaceSelections.clear();
  }
  for (const window of BrowserWindow.getAllWindows()) {
    const expectedUrl = expectedRendererUrls.get(window.webContents.id);
    if (expectedUrl && window.webContents.getURL() === expectedUrl) {
      window.webContents.send(ENVIRONMENT_STATUS_CHANNEL, snapshot);
    }
  }
});

app.on("before-quit", (event) => {
  mcp.close();
  if (isQuitting) return;
  event.preventDefault();
  if (!shutdownPromise) {
    // The local server can stop before hosted requests finish draining.
    // Never leave a partially shut down workspace open for interaction.
    const visible = BrowserWindow.getAllWindows().filter(win =>
      win.isVisible() && expectedRendererUrls.has(win.webContents.id));
    for (const win of visible) win.hide();
    pendingWorkspaceSelections.clear();
    codexPreparation?.controller.abort();
    const stopLocal = (desktopStartup ?? Promise.resolve()).catch(() => undefined).then(() =>
      Promise.all([nativeHostSetup?.close(), localAppServer.stop()]));
    shutdownPromise = Promise.all([stopLocal, hostedAccount?.close(), localPublication?.close(), codexPreparation?.result]).then(() => {
      isQuitting = true;
      app.quit();
    }).catch(() => {
      shutdownPromise = null;
      for (const win of visible) if (!win.isDestroyed()) win.show();
      dialog.showErrorBox(
        "Local runtime is still running",
        "LegionCode could not confirm that its local runtime stopped. Try quitting again.",
      );
    });
  }
});
app.on("window-all-closed", () => app.quit());
