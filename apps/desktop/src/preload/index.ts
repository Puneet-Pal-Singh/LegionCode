import { STORAGE_CHANNEL, StorageCommand, StorageResult } from "../shared/storage";
import { DEVICE_KEY_CLOUD_CHANNEL, DeviceKeyCloudRequest, DeviceKeyCloudReceipt } from "../shared/device-key-cloud";
import { agentDiscovery, MCP_DISCOVERY } from "../shared/mcpDiscovery";
import { MCP_CONTENT, contentRequest, contentReply, MCP_PICKER, pickerRequest, pickerReply } from "../shared/mcp-content";
import { WEB_MCP_LIST, webPages } from "../shared/web-mcp";
import { MCP_CHANNEL, command as mcpCommand, reply as mcpReply } from "../shared/mcp";
import { PROFILE_CHANNEL, CATALOG_CHANNEL, CatalogKind, CatalogResult, ProfileCommand, ProfileSnapshot } from "../shared/local-provider-profile";
import { ENTIRE_CHANNEL, EntireCommandSchema, EntireStatusSchema } from "../shared/entire-connector";
import { BrowserElementSchema } from "../shared/browser-annotation";
import { BROWSER_COMMAND_CHANNEL, BROWSER_EVENT_CHANNEL, BrowserCommandSchema, BrowserEventSchema, BrowserScreenshotSchema } from "../shared/desktop-browser";
import { TERMINAL_COMMAND_CHANNEL, TERMINAL_EVENT_CHANNEL, TerminalCommandSchema, TerminalEventSchema } from "../shared/desktop-terminal";
import { contextBridge, ipcRenderer, webFrame } from "electron";
import { windowZoomFactor, windowZoomPercent } from "../shared/window-zoom";
import { HOSTED_ACCOUNT_CHANNEL, HostedAccountCommandSchema, HostedAccountSnapshotSchema } from "../shared/hosted-account";
import {
  CANCEL_HOSTED_DRAFT, CancelHostedDraftSchema, HOSTED_REQUEST_CHANNEL, HOSTED_RESPONSE_CHANNEL, HostedRequestSchema,
  assertHostedHarnessScope, HostedRequestResultSchema, HostedResponseEventSchema, parseHostedEnvelope, sameHostedScope,
  type HostedResponseMetadata,
} from "../shared/hosted-request";
import { z } from "zod";

import {
  AppServerRequestSchema,
  assertLocalAppServerRequestBudget,
  AppServerResponseSchema,
} from "@legioncode/app-server/protocol";
import {
  AppServerEnvironmentSnapshotSchema,
} from "@repo/platform-protocol";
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
  InstalledDesktopHarnessSchema,
  LOCAL_CODEX_CONNECTION_SAVE_CHANNEL,
  DesktopLocalCodexConnectionRequestSchema,
  DesktopLocalCodexConnectionResultSchema,
  CODEX_RUNTIME_PREPARE_CHANNEL,
  DesktopCodexRuntimePreparationSchema,
  PROJECT_DISPLAY_PATH_CHANNEL, ProjectDisplayId, ProjectDisplayPath,
  WORKSPACE_OPEN_FILE_CHANNEL,
  DesktopOpenWorkspaceFileSchema,
  OPEN_FILE_COPY_CHANNEL,
  DesktopOpenFileCopySchema,
  DesktopOpenFileCopyResultSchema,
  CLOUD_THREAD_REQUESTED_CHANNEL,
  TAKE_CLOUD_THREAD_CHANNEL,
  CloudThreadTargetSchema,
  WORKSPACE_OPEN_REQUESTED_CHANNEL,
  CREDENTIAL_COMMAND_CHANNEL,
  DesktopCredentialCommandSchema,
  DesktopCredentialResultSchema,
  type DesktopApi,
  type DesktopBuildInfo,
} from "../shared/desktop-api";
import { DesktopLocalPublicationCommandSchema, DesktopLocalPublicationReplySchema } from "../shared/local-publication";

const WorkspaceSelectionSchema = z
  .object({
    selectionToken: z.string().min(32).max(512),
    displayName: z.string().min(1).max(255),
  })
  .strict();
const BuildInfoSchema = z
  .object({
    version: z.string().min(1).max(120),
    platform: z.enum([
      "aix", "android", "darwin", "freebsd", "haiku", "linux", "openbsd", "sunos", "win32",
    ]),
    arch: z.enum([
      "arm", "arm64", "ia32", "loong64", "mips", "mipsel", "ppc64", "riscv64", "s390x", "x64",
    ]),
    packaged: z.boolean(),
    machineName: z.string().min(1).max(255),
  })
  .strict();

// Only a real activation of this provider's Cloud button can authorize one copy.
// The renderer serializes writes, so a short delay before the IPC call is possible.
let keyActivation: { provider: string; workspace: string; expires: number } | undefined;
window.addEventListener("click", event => {
  if (!event.isTrusted) return;
  const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("button[data-cloud-key]") : null;
  const provider = button?.dataset.cloudKey;
  const workspace = button?.dataset.cloudWorkspace;
  keyActivation = provider && workspace && !button?.disabled
    ? { provider, workspace, expires: performance.now() + 5000 } : undefined;
}, true);

const desktopApi: DesktopApi = {
  getWindowZoom: () => windowZoomPercent(webFrame.getZoomFactor()),
  setWindowZoom: percent => webFrame.setZoomFactor(windowZoomFactor(z.number().int().min(25).max(500).parse(percent))),
  localHooks: command => ipcRenderer.invoke(LOCAL_HOOKS_CHANNEL, command),
  hostedHooks: command => ipcRenderer.invoke(HOSTED_HOOKS_CHANNEL, command),
  entire: async command => EntireStatusSchema.parse(
    await ipcRenderer.invoke(ENTIRE_CHANNEL, EntireCommandSchema.parse(command)),
  ),
  projectDisplayPath: async id => ProjectDisplayPath.parse(
    await ipcRenderer.invoke(PROJECT_DISPLAY_PATH_CHANNEL, ProjectDisplayId.parse(id)),
  ),
  storage: async command => StorageResult.parse(await ipcRenderer.invoke(STORAGE_CHANNEL, StorageCommand.parse(command))),
  openWorkspaceFile: async (command) => {
    await ipcRenderer.invoke(WORKSPACE_OPEN_FILE_CHANNEL, DesktopOpenWorkspaceFileSchema.parse(command));
  },
  openFileCopy: async command => DesktopOpenFileCopyResultSchema.parse(
    await ipcRenderer.invoke(OPEN_FILE_COPY_CHANNEL, DesktopOpenFileCopySchema.parse(command)),
  ),
  browser: async (command) => { await ipcRenderer.invoke(BROWSER_COMMAND_CHANNEL, BrowserCommandSchema.parse(command)); },
  captureLocalPreview: async (id, url) => BrowserScreenshotSchema.parse(await ipcRenderer.invoke(
    BROWSER_COMMAND_CHANNEL, BrowserCommandSchema.parse({ operation: "compare-preview", id, url }),
  )),
  captureBrowser: async (id) => BrowserScreenshotSchema.parse(await ipcRenderer.invoke(
    BROWSER_COMMAND_CHANNEL, BrowserCommandSchema.parse({ operation: "capture", id }),
  )),
  inspectBrowserElement: async (id, url, point) => BrowserElementSchema.nullable().parse(await ipcRenderer.invoke(
    BROWSER_COMMAND_CHANNEL, BrowserCommandSchema.parse({ operation: "inspect-element", id, point, url }),
  )),
  saveBrowserScreenshot: async (id, png) => z.boolean().parse(await ipcRenderer.invoke(
    BROWSER_COMMAND_CHANNEL, BrowserCommandSchema.parse({ operation: "save-screenshot", id, png }),
  )),
  onBrowserEvent: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, value: unknown) => {
      const result = BrowserEventSchema.safeParse(value);
      if (result.success) listener(result.data);
    };
    ipcRenderer.on(BROWSER_EVENT_CHANNEL, handler);
    return () => ipcRenderer.removeListener(BROWSER_EVENT_CHANNEL, handler);
  },
  terminal: async (command) => { await ipcRenderer.invoke(TERMINAL_COMMAND_CHANNEL, TerminalCommandSchema.parse(command)); },
  onTerminalEvent: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, value: unknown) => {
      const result = TerminalEventSchema.safeParse(value);
      if (result.success) listener(result.data);
    };
    ipcRenderer.on(TERMINAL_EVENT_CHANNEL, handler);
    return () => ipcRenderer.removeListener(TERMINAL_EVENT_CHANNEL, handler);
  },
  useDeviceKeyInCloud: async (value) => {
    const activation = keyActivation;
    keyActivation = undefined;
    const request = DeviceKeyCloudRequest.parse(value);
    if (!activation || activation.expires < performance.now() ||
        activation.provider !== request.providerId || activation.workspace !== request.workspaceId)
      throw new Error("Select Use in Cloud again.");
    return DeviceKeyCloudReceipt.parse(await ipcRenderer.invoke(DEVICE_KEY_CLOUD_CHANNEL, request));
  },
  hostedAccount: async (command) => HostedAccountSnapshotSchema.parse(
    await ipcRenderer.invoke(HOSTED_ACCOUNT_CHANNEL, HostedAccountCommandSchema.parse(command)),
  ),
  cancelHostedDraft: async (value) => {
    await ipcRenderer.invoke(CANCEL_HOSTED_DRAFT, CancelHostedDraftSchema.parse(value));
  },
  hostedRequest: async (value, onResponse) => {
    const input = HostedRequestSchema.parse(value);
    assertHostedHarnessScope(parseHostedEnvelope(input.serializedEnvelope), input.scope);
    let observed = false;
    let callbackFailed = false;
    const observe = (metadata: HostedResponseMetadata) => {
      if (observed) return;
      observed = true;
      try { onResponse?.(metadata); } catch { callbackFailed = true; }
    };
    const listener = (_event: Electron.IpcRendererEvent, value: unknown) => {
      const parsed = HostedResponseEventSchema.safeParse(value);
      if (parsed.success && parsed.data.requestId === input.requestId && sameHostedScope(parsed.data.scope, input.scope)) {
        observe(parsed.data.metadata);
      }
    };
    ipcRenderer.on(HOSTED_RESPONSE_CHANNEL, listener);
    try {
      // Await the original invocation even if a response observer throws.
      const result = HostedRequestResultSchema.parse(await ipcRenderer.invoke(HOSTED_REQUEST_CHANNEL, input));
      if (result.requestId !== input.requestId || !sameHostedScope(result.scope, input.scope)) {
        throw new Error("Hosted response scope changed");
      }
      if (result.metadata) observe(result.metadata);
      if (callbackFailed) throw new Error("Hosted response observer failed");
      return result;
    } finally {
      ipcRenderer.removeListener(HOSTED_RESPONSE_CHANNEL, listener);
    }
  },
  request: async (envelope) => {
    const publication = DesktopLocalPublicationCommandSchema.safeParse(envelope);
    if (publication.success) return DesktopLocalPublicationReplySchema.parse(
      await ipcRenderer.invoke(APP_SERVER_REQUEST_CHANNEL, publication.data),
    );
    const request = AppServerRequestSchema.parse(envelope);
    assertLocalAppServerRequestBudget(request);
    const response = AppServerResponseSchema.parse(
      await ipcRenderer.invoke(APP_SERVER_REQUEST_CHANNEL, request),
    );
    if (response.method !== request.method) {
      throw new Error("Desktop App Server response did not match its request");
    }
    return response;
  },
  getBuildInfo: async () => BuildInfoSchema.parse(
    await ipcRenderer.invoke(BUILD_INFO_CHANNEL),
  ) satisfies DesktopBuildInfo,
  getEnvironment: async () =>
    AppServerEnvironmentSnapshotSchema.parse(
      await ipcRenderer.invoke(ENVIRONMENT_SNAPSHOT_CHANNEL),
    ),
  onEnvironmentStatus: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, snapshot: unknown) => {
      const parsed = AppServerEnvironmentSnapshotSchema.safeParse(snapshot);
      if (parsed.success) listener(parsed.data);
    };
    ipcRenderer.on(ENVIRONMENT_STATUS_CHANNEL, handler);
    return () => ipcRenderer.removeListener(ENVIRONMENT_STATUS_CHANNEL, handler);
  },
  restartEnvironment: async () => {
    await ipcRenderer.invoke(ENVIRONMENT_RESTART_CHANNEL);
  },
  takeCloudThread: async () =>
    CloudThreadTargetSchema.nullable().parse(await ipcRenderer.invoke(TAKE_CLOUD_THREAD_CHANNEL)),
  onCloudThreadRequested: (listener) => {
    const handler = () => listener();
    ipcRenderer.on(CLOUD_THREAD_REQUESTED_CHANNEL, handler);
    return () => ipcRenderer.removeListener(CLOUD_THREAD_REQUESTED_CHANNEL, handler);
  },
  onOpenWorkspaceRequested: (listener) => {
    const handler = () => listener();
    ipcRenderer.on(WORKSPACE_OPEN_REQUESTED_CHANNEL, handler);
    return () => ipcRenderer.removeListener(WORKSPACE_OPEN_REQUESTED_CHANNEL, handler);
  },
  pickWorkspace: async (request = "open-folder") => {
    const selection: unknown = await ipcRenderer.invoke(WORKSPACE_PICK_CHANNEL, WorkspacePickRequestSchema.parse(request));
    return selection === null ? null : WorkspaceSelectionSchema.parse(selection);
  },
  localProviderProfile: async (kind, command) => ProfileSnapshot.parse(await ipcRenderer.invoke(PROFILE_CHANNEL, CatalogKind.parse(kind), ProfileCommand.parse(command))),
  localProviderCatalog: async kind => CatalogResult.parse(await ipcRenderer.invoke(CATALOG_CHANNEL,
    kind === "public-review" || kind === "codex-review" ? kind : CatalogKind.parse(kind))),
  mcpPicker: async request => pickerReply.parse(await ipcRenderer.invoke(MCP_PICKER, pickerRequest.parse(request))),
  mcpContent: async request => contentReply.parse(await ipcRenderer.invoke(MCP_CONTENT, contentRequest.parse(request))),
  listWebMcp: async discover => webPages.parse(await ipcRenderer.invoke(WEB_MCP_LIST, discover === true)),
  publicInstructions: url => ipcRenderer.invoke("desktop:public-instructions", url),
  discoverMcp: async () => agentDiscovery.parse(await ipcRenderer.invoke(MCP_DISCOVERY)),
  manageMcp: async command => mcpReply.parse(await ipcRenderer.invoke(MCP_CHANNEL, mcpCommand.parse(command))),
  openAgentInstallGuide: async (kind, page) => {
    await ipcRenderer.invoke(AGENT_INSTALL_GUIDE_CHANNEL, GuideAgent.parse(kind), page);
  },
  listInstalledHarnesses: async () => z.array(InstalledDesktopHarnessSchema)
    .max(InstalledDesktopHarnessSchema.options.length)
    .parse(await ipcRenderer.invoke(INSTALLED_HARNESSES_CHANNEL)),
  saveLocalCodexConnection: async (input) => {
    const scope = DesktopLocalCodexConnectionRequestSchema.parse(input);
    const result = DesktopLocalCodexConnectionResultSchema.parse(
      await ipcRenderer.invoke(LOCAL_CODEX_CONNECTION_SAVE_CHANNEL, scope),
    );
    if (result.state === "saved" && (
      result.instance.workspaceId !== scope.workspaceId ||
      result.instance.environmentId !== scope.environmentId
    )) {
      throw new Error("Saved Codex connection belongs to a different workspace");
    }
    return result;
  },
  prepareCodexRuntime: async () => DesktopCodexRuntimePreparationSchema.parse(
    await ipcRenderer.invoke(CODEX_RUNTIME_PREPARE_CHANNEL),
  ),
  credential: async (command) => {
    const parsedCommand = DesktopCredentialCommandSchema.parse(command);
    const result: unknown = await ipcRenderer.invoke(CREDENTIAL_COMMAND_CHANNEL, parsedCommand);
    return DesktopCredentialResultSchema.parse(result);
  },
};

contextBridge.exposeInMainWorld("desktop", Object.freeze(desktopApi));
