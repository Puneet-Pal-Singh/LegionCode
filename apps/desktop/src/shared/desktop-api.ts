import { z } from "zod";
import { BYOKConnectRequestSchema, ProviderIdSchema } from "@repo/shared-types";
import type { AppServerRequest } from "@legioncode/app-server/protocol";
import type { LocalAppServerMessage } from "@legioncode/app-server/local-process";
import type { AppServerEnvironmentSnapshot } from "@repo/platform-protocol";

export const APP_SERVER_REQUEST_CHANNEL = "desktop:app-server-request";
export const BUILD_INFO_CHANNEL = "desktop:get-build-info";
export const ENVIRONMENT_SNAPSHOT_CHANNEL = "desktop:get-environment";
export const ENVIRONMENT_STATUS_CHANNEL = "desktop:environment-status";
export const ENVIRONMENT_RESTART_CHANNEL = "desktop:restart-environment";
export const WORKSPACE_PICK_CHANNEL = "desktop:pick-workspace";
export const HOSTED_AGENTS_OPEN_CHANNEL = "desktop:open-cloud-agents";
export const CODEX_RUNTIME_PREPARE_CHANNEL = "desktop:prepare-codex-runtime";
export const CODEX_RUNTIME_STATUS_CHANNEL = "desktop:codex-runtime-status";
export const CREDENTIAL_COMMAND_CHANNEL = "desktop:credential-command";

export const DESKTOP_PROVIDER_CREDENTIAL_DIRECTORY = "provider-credentials";
export const HostedAgentsOpenResultSchema = z.enum(["opened", "update-required"]);
export type HostedAgentsOpenResult = z.infer<typeof HostedAgentsOpenResultSchema>;

export const DesktopCodexRuntimeStatusSchema = z.union([
  z.object({ state: z.enum(["not_prepared", "unsupported", "unavailable"]) }).strict(),
  z.object({
    state: z.literal("observed"),
    account: z.enum(["chatgpt", "api_key", "signed_out", "unavailable"]),
    models: z.union([
      z.object({ state: z.literal("unavailable") }).strict(),
      z.object({
        state: z.literal("available"),
        count: z.number().int().nonnegative(),
        defaultModel: z.string().min(1).max(128).nullable(),
        hasMore: z.boolean(),
      }).strict(),
    ]),
  }).strict(),
]);

export type DesktopCodexRuntimeStatus = z.infer<typeof DesktopCodexRuntimeStatusSchema>;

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
  status: z.enum(["present", "missing", "unavailable"]),
}).strict();

export const DesktopCredentialCommandSchema = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("save"), request: BYOKConnectRequestSchema }).strict(),
  z.object({ operation: z.literal("delete"), providerId: ProviderIdSchema }).strict(),
  z.object({ operation: z.literal("list") }).strict(),
  z.object({ operation: z.literal("status"), providerId: ProviderIdSchema }).strict(),
]);

export const DesktopCredentialResultSchema = z.union([
  z.object({ ok: z.literal(true) }).strict(),
  DesktopCredentialStatusSchema,
  z.array(DesktopCredentialStatusSchema),
]);

export type DesktopCredentialStatus = z.infer<typeof DesktopCredentialStatusSchema>;

export type DesktopCredentialCommand = z.infer<typeof DesktopCredentialCommandSchema>;
export type DesktopCredentialResult = z.infer<typeof DesktopCredentialResultSchema>;

export type DesktopBuildInfo = {
  version: string;
  platform: NodeJS.Platform;
  arch: NodeJS.Architecture;
  packaged: boolean;
};

export type WorkspaceSelection = {
  selectionToken: string;
  displayName: string;
};

export type DesktopApi = {
  request(envelope: AppServerRequest): Promise<unknown>;
  getBuildInfo(): Promise<DesktopBuildInfo>;
  getEnvironment(): Promise<AppServerEnvironmentSnapshot>;
  onEnvironmentStatus(
    listener: (snapshot: AppServerEnvironmentSnapshot) => void,
  ): () => void;
  restartEnvironment(): Promise<void>;
  pickWorkspace(): Promise<WorkspaceSelection | null>;
  openCloudAgents(): Promise<HostedAgentsOpenResult>;
  prepareCodexRuntime(): Promise<DesktopCodexRuntimePreparation>;
  getCodexRuntimeStatus(): Promise<DesktopCodexRuntimeStatus>;
  credential(command: DesktopCredentialCommand): Promise<DesktopCredentialResult>;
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
  nativeWriterFenceDirectory?: string;
  nativeFilesystemHelperPath?: string;
  nativeProcessHelperPath?: string;
};

export type LocalAppServerStartMessage = {
  type: "start";
  credential: string;
  serverVersion: string;
  storageDirectory: string;
  protectedHostRoots?: readonly string[];
  nativeWriterFenceDirectory?: string;
  nativeFilesystemHelperPath?: string;
  nativeProcessHelperPath?: string;
};
