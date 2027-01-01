import type { DeviceKeyCloudInput, DeviceKeyCloudResult } from "./device-key-cloud";
import type { AgentDiscovery } from "./mcpDiscovery";
import type { ContentReply, ContentRequest, PickerRequest, PickerReply } from "./mcp-content";
import type { WebMcpSummary } from "./web-mcp";
import type { McpCommand, McpReply } from "./mcp";
import type { CatalogKind, CatalogResult, ProfileCommand, ProfileSnapshot } from "./local-provider-profile";
import type { BrowserElement, BrowserPoint } from "./browser-annotation";
import type { BrowserCommand, BrowserEvent } from "./desktop-browser";
import type { TerminalCommand, TerminalEvent } from "./desktop-terminal";
import { z } from "zod";
import { BYOKConnectRequestSchema, ProviderIdSchema } from "@repo/shared-types";
import { LocalWorkspaceReadFileParamsSchema, type AppServerRequest } from "@legioncode/app-server/protocol";
import type { LocalAppServerMessage } from "@legioncode/app-server/local-process";
import {
  APP_SERVER_DEFAULT_MAX_RESPONSE_BYTES,
  HostedSessionParamsSchema,
  ThreadIdSchema,
  HarnessInstanceStatusSchema,
  HarnessStatusRequestSchema,
  ProtocolTimestampSchema,
  LocalWorkspaceGrantSchema,
  WorkspaceIdSchema,
  type AppServerEnvironmentSnapshot,
} from "@repo/platform-protocol";
import type { HostedAccountCommand, HostedAccountSnapshot } from "./hosted-account";
import type { HostedRequest, HostedRequestResult, HostedResponseMetadata } from "./hosted-request";
import type { NativeHostBrokerConfiguration } from "./native-host-broker-config";
import type { DesktopLocalPublicationCommand } from "./local-publication";

export const APP_SERVER_REQUEST_CHANNEL = "desktop:app-server-request";
export const BUILD_INFO_CHANNEL = "desktop:get-build-info";
export const ENVIRONMENT_SNAPSHOT_CHANNEL = "desktop:get-environment";
export const ENVIRONMENT_STATUS_CHANNEL = "desktop:environment-status";
export const ENVIRONMENT_RESTART_CHANNEL = "desktop:restart-environment";
export const PROJECT_DISPLAY_PATH_CHANNEL = "desktop:project-display-path";
export const ProjectDisplayId = WorkspaceIdSchema;
export const ProjectDisplayPath = z.string().min(1).max(4096).regex(/^[^\x00-\x1f\x7f]+$/u);
export const WORKSPACE_OPEN_FILE_CHANNEL = "desktop:open-workspace-file";
export const DesktopOpenWorkspacePathSchema = LocalWorkspaceReadFileParamsSchema.extend({
  path: z.union([LocalWorkspaceReadFileParamsSchema.shape.path, z.literal(".")]),
});
export const DesktopOpenWorkspaceFileSchema = DesktopOpenWorkspacePathSchema.extend({
  target: z.enum(["vscode", "finder"]),
});
export type DesktopOpenWorkspaceFile = z.infer<typeof DesktopOpenWorkspaceFileSchema>;
export const OPEN_FILE_COPY_CHANNEL = "desktop:open-file-copy";
// A preview has no local path authority. The main process owns the destination.
export const DesktopOpenFileCopySchema = z.object({
  target: DesktopOpenWorkspaceFileSchema.shape.target,
  name: z.string().min(1).max(255).regex(/^[^/\\\0]+$/u),
  content: z.string().max(APP_SERVER_DEFAULT_MAX_RESPONSE_BYTES)
    .refine(text => !text.includes("\0") && new TextEncoder().encode(text).length <= APP_SERVER_DEFAULT_MAX_RESPONSE_BYTES),
}).strict();
export const DesktopOpenFileCopyResultSchema = z.enum([
  "opened", "cancelled", "invalid-name", "exists", "save-failed", "open-failed",
]);
export type DesktopOpenFileCopy = z.infer<typeof DesktopOpenFileCopySchema>;
export type DesktopOpenFileCopyResult = z.infer<typeof DesktopOpenFileCopyResultSchema>;
export const WORKSPACE_PICK_CHANNEL = "desktop:pick-workspace";
export const AGENT_INSTALL_GUIDE_CHANNEL = "desktop:agent-install-guide";
export const GuideAgent = z.enum(["codex", "claude", "opencode", "antigravity"]);
export const INSTALLED_HARNESSES_CHANNEL = "desktop:list-installed-harnesses";
export const LOCAL_CODEX_CONNECTION_SAVE_CHANNEL = "desktop:save-local-codex-connection";
export const CODEX_RUNTIME_PREPARE_CHANNEL = "desktop:prepare-codex-runtime";
export const CLOUD_THREAD_REQUESTED_CHANNEL = "desktop:cloud-thread-requested";
export const TAKE_CLOUD_THREAD_CHANNEL = "desktop:take-cloud-thread";
export const CloudThreadTargetSchema = z.union([HostedSessionParamsSchema.shape.sessionId, ThreadIdSchema]);

export const WORKSPACE_OPEN_REQUESTED_CHANNEL = "desktop:open-workspace-requested";
export const CREDENTIAL_COMMAND_CHANNEL = "desktop:credential-command";
export const DesktopGitHubPullRequestUrlSchema = z.string().max(512).regex(
  /^https:\/\/github\.com\/[A-Za-z0-9-]+\/(?!\.{1,2}\/)[A-Za-z0-9_.-]+\/pull\/[1-9][0-9]*(?![\s\S])/,
);

export const DESKTOP_PROVIDER_CREDENTIAL_DIRECTORY = "provider-credentials";

export const InstalledDesktopHarnessSchema = z.enum(["codex", "claude", "opencode", "antigravity", "gemini", "pi"]);
export type InstalledDesktopHarness = z.infer<typeof InstalledDesktopHarnessSchema>;

export const DesktopCodexSignInStatusSchema = z.union([
  z.object({ state: z.enum(["not_found", "unavailable"]) }).strict(),
  z.object({
    state: z.enum(["chatgpt", "api_key", "signed_out"]),
    version: z.string().max(48).regex(/^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/u),
  }).strict(),
]);

export type DesktopCodexSignInStatus = z.infer<typeof DesktopCodexSignInStatusSchema>;

// A reference to the signed-in standalone CLI profile, never a credential.
export const LOCAL_CODEX_SUBSCRIPTION_CONNECTION_ID = "desktop-local-codex-chatgpt-v1";
export const DesktopLocalCodexConnectionRequestSchema = HarnessStatusRequestSchema.extend({
  grantedAt: ProtocolTimestampSchema,
}).strict().refine(({ workspaceId }) => WorkspaceIdSchema.safeParse(workspaceId).success);
export type DesktopLocalCodexConnectionRequest = z.infer<typeof DesktopLocalCodexConnectionRequestSchema>;

export const DesktopLocalCodexConnectionResultSchema = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("saved"),
    instance: HarnessInstanceStatusSchema.refine((instance) =>
      instance.harness === "codex" && instance.connectionId === LOCAL_CODEX_SUBSCRIPTION_CONNECTION_ID,
    ),
  }).strict(),
  z.object({ state: z.literal("sign_in_required"), signIn: DesktopCodexSignInStatusSchema }).strict(),
  z.object({ state: z.literal("workspace_changed") }).strict(),
  z.object({ state: z.literal("unavailable") }).strict(),
]);
export type DesktopLocalCodexConnectionResult = z.infer<typeof DesktopLocalCodexConnectionResultSchema>;

export const DesktopCodexRuntimePreparationSchema = z.union([
  z.object({ state: z.enum(["unsupported", "unavailable"]) }).strict(),
  z.object({
    state: z.enum(["prepared", "already_present"]),
    version: z.string().min(1).max(48),
  }).strict(),
]);
export type DesktopCodexRuntimePreparation = z.infer<typeof DesktopCodexRuntimePreparationSchema>;

export const DesktopCredentialStatusSchema = z.object({
  providerId: ProviderIdSchema,
  status: z.enum(["present", "saved", "missing", "unavailable"]),
}).strict();

export const DesktopCredentialCommandSchema = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("save"), request: BYOKConnectRequestSchema }).strict(),
  z.object({ operation: z.literal("delete"), providerId: ProviderIdSchema }).strict(),
  z.object({ operation: z.literal("list") }).strict(),
  z.object({ operation: z.literal("codex-sign-in-status") }).strict(),
  z.object({ operation: z.literal("status"), providerId: ProviderIdSchema }).strict(),
]);

export const DesktopCredentialResultSchema = z.union([
  z.object({ ok: z.literal(true) }).strict(),
  DesktopCredentialStatusSchema,
  z.array(DesktopCredentialStatusSchema),
  z.object({ codexSignIn: DesktopCodexSignInStatusSchema }).strict(),
]);

export type DesktopCredentialStatus = z.infer<typeof DesktopCredentialStatusSchema>;

export type DesktopCredentialCommand = z.infer<typeof DesktopCredentialCommandSchema>;
export type DesktopCredentialResult = z.infer<typeof DesktopCredentialResultSchema>;

export type DesktopBuildInfo = {
  version: string;
  platform: NodeJS.Platform;
  arch: NodeJS.Architecture;
  packaged: boolean;
  machineName: string;
};

export const WorkspaceCloneUrlSchema = z.string().trim().max(2048).url().refine((value) => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && Boolean(url.hostname) && url.pathname !== "/" &&
      !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}, "Enter an HTTPS repository URL without credentials or parameters.");
export const WorkspaceProjectNameSchema = z.string().trim().min(1).max(96).refine(
  (name) => /^[^\\/:*?"<>|\x00-\x1f]+$/u.test(name) && !name.endsWith("."),
  "Enter a project name that can be used for a folder.",
);
export const WorkspacePickRequestSchema = z.union([
  z.literal("open-folder"),
  z.discriminatedUnion("mode", [
    z.object({ mode: z.literal("open-repository"), repository: LocalWorkspaceGrantSchema.shape.githubRepository.unwrap().unwrap() }).strict(),
    z.object({ mode: z.literal("managed-worktree"), workspaceId: WorkspaceIdSchema, grantedAt: ProtocolTimestampSchema }).strict(),
    z.object({ mode: z.literal("new-project"), name: WorkspaceProjectNameSchema }).strict(),
    z.object({ mode: z.literal("clone-url"), url: WorkspaceCloneUrlSchema }).strict(),
  ]),
]);
export type WorkspacePickRequest = z.infer<typeof WorkspacePickRequestSchema>;

export type WorkspaceSelection = {
  selectionToken: string;
  displayName: string;
};

export const LOCAL_HOOKS_CHANNEL = "desktop:local-hooks";
export const HOSTED_HOOKS_CHANNEL = "desktop:hosted-hooks";
export type HostedHooksCommand = {
  scope: import("./hosted-request").HostedRequestScope;
  workspaceId: string;
} & (
  | { operation: "list" }
  | { operation: "update"; definition: import("@legioncode/sdk").HookDefinition }
  | { operation: "delete"; handlerId: string }
);

export type DesktopApi = {
  getWindowZoom(): number;
  setWindowZoom(percent: number): void;
  localHooks(command: import("./local-hooks").LocalHooksCommand): Promise<import("./local-hooks").LocalHookRow[]>;
  hostedHooks(command: HostedHooksCommand): Promise<unknown>;
  entire(command: import("./entire-connector").EntireCommand): Promise<import("./entire-connector").EntireStatus>;
  browser(command: BrowserCommand): Promise<void>;
  captureLocalPreview(id: string, url: string): Promise<string>;
  captureBrowser(id: string): Promise<string>;
  inspectBrowserElement(id: string, url: string, point: BrowserPoint): Promise<BrowserElement | null>;
  saveBrowserScreenshot(id: string, png: string): Promise<boolean>;
  onBrowserEvent(listener: (event: BrowserEvent) => void): () => void;
  terminal(command: TerminalCommand): Promise<void>;
  onTerminalEvent(listener: (event: TerminalEvent) => void): () => void;
  request(envelope: AppServerRequest | DesktopLocalPublicationCommand): Promise<unknown>;
  getBuildInfo(): Promise<DesktopBuildInfo>;
  getEnvironment(): Promise<AppServerEnvironmentSnapshot>;
  onEnvironmentStatus(
    listener: (snapshot: AppServerEnvironmentSnapshot) => void,
  ): () => void;
  restartEnvironment(): Promise<void>;
  takeCloudThread(): Promise<string | null>;
  onCloudThreadRequested(listener: () => void): () => void;
  onOpenWorkspaceRequested(listener: () => void): () => void;
  projectDisplayPath(workspaceId: z.infer<typeof ProjectDisplayId>): Promise<string>;
  storage(command: import("./storage").StorageRequest): Promise<import("./storage").StorageResponse>;
  openWorkspaceFile(command: DesktopOpenWorkspaceFile): Promise<void>;
  openFileCopy(command: DesktopOpenFileCopy): Promise<DesktopOpenFileCopyResult>;
  pickWorkspace(request?: WorkspacePickRequest): Promise<WorkspaceSelection | null>;
  localProviderProfile(kind: CatalogKind, command: ProfileCommand): Promise<ProfileSnapshot>;
  localProviderCatalog(kind: CatalogKind): Promise<z.infer<typeof CatalogResult>>;
  mcpPicker(request: PickerRequest): Promise<PickerReply>;
  mcpContent(request: ContentRequest): Promise<ContentReply>;
  listWebMcp(discover?: boolean): Promise<WebMcpSummary[]>;
  publicInstructions(url: string): Promise<string>;
  discoverMcp(): Promise<AgentDiscovery>;
  manageMcp(command: McpCommand): Promise<McpReply>;
  openAgentInstallGuide(kind: z.infer<typeof GuideAgent>, page?: "keys" | "docs"): Promise<void>;
  listInstalledHarnesses(): Promise<InstalledDesktopHarness[]>;
  saveLocalCodexConnection(scope: DesktopLocalCodexConnectionRequest): Promise<DesktopLocalCodexConnectionResult>;
  prepareCodexRuntime(): Promise<DesktopCodexRuntimePreparation>;
  useDeviceKeyInCloud(request: DeviceKeyCloudInput): Promise<DeviceKeyCloudResult>;
  credential(command: DesktopCredentialCommand): Promise<DesktopCredentialResult>;
  hostedAccount(command: HostedAccountCommand): Promise<HostedAccountSnapshot>;
  cancelHostedDraft(request: Pick<HostedRequest, "scope" | "requestId">): Promise<void>;
  hostedRequest(request: HostedRequest, onResponse?: (metadata: HostedResponseMetadata) => void): Promise<HostedRequestResult>;
};

export type DesktopEnvironmentConfig = AppServerEnvironmentSnapshot;

export type DesktopEnvironmentConnection = {
  baseUrl: string;
  credential: string;
};

export type { LocalAppServerMessage };
export type LocalAppServerReadyMessage = Extract<LocalAppServerMessage, { type: "ready" }>;
export type LocalAppServerFatalMessage = Extract<LocalAppServerMessage, { type: "fatal" }>;

/** Main-to-utility control only; never a renderer/App Server command. */
export type LocalAppServerShutdownMessage = { type: "shutdown" };

/** Private main/supervisor/utility configuration, never exposed by DesktopApi. */
export type LocalAppServerHostConfig = {
  protectedHostRoots: readonly string[];
  reservedStorageRoots?: readonly string[];
  nativeWriterFenceDirectory?: string;
  nativeFilesystemHelperPath?: string;
  nativeProcessHelperPath?: string;
  nativeHostBroker?: NativeHostBrokerConfiguration;
};

export type LocalAppServerStartMessage = {
  type: "start";
  credential: string;
  serverVersion: string;
  storageDirectory: string;
  protectedHostRoots?: readonly string[];
  reservedStorageRoots?: readonly string[];
  nativeWriterFenceDirectory?: string;
  nativeFilesystemHelperPath?: string;
  nativeProcessHelperPath?: string;
  nativeHostBroker?: NativeHostBrokerConfiguration;
};
