import { AXIS_PROVIDER_ID, getLaunchSupportedProviders } from "@repo/shared-types";
import type {
  BYOKCredentialConnectRequest,
  BYOKPreference,
  ProviderConnectionConfig,
  ProviderRegistryEntry,
} from "@repo/shared-types";
import type { ModelPickerModel } from "./modelPickerTypes.js";

export function apiKeyProviders(catalog?: ProviderRegistryEntry[]) {
  return getLaunchSupportedProviders(catalog).filter(entry =>
    entry.providerId !== AXIS_PROVIDER_ID && entry.authModes.includes("api_key"));
}

/** Metadata only. Native credentials are identified by their actual provider;
 * hosted credentials additionally retain their canonical credential ID. */
export interface ProviderSettingsCredential {
  admissionId?: string;
  providerId: string;
  credentialId?: string;
  label?: string;
  keyFingerprint?: string;
  status?: string;
}
export function isUsableCredential({ status }: ProviderSettingsCredential): boolean {
  return status === undefined || status === "present" || status === "connected";
}

export type ProviderSettingsModel = ModelPickerModel & { provider?: string };
export const providerCredentialKey = (
  credential: ProviderSettingsCredential,
): string => credential.credentialId ?? credential.providerId;

export interface ProviderSettingsPort {
  status: "idle" | "loading" | "ready" | "error";
  error: string | null;
  credentialScopeKey?: string;
  credentialStorage?: "device" | "cloud";
  /** Device-only keys offered for explicit copying, never usable Cloud credentials. */
  deviceKeys?: {
    workspaceId: string;
    providers: ReadonlyArray<Pick<ProviderRegistryEntry, "providerId" | "displayName">>;
    pendingProviderId?: string;
    error?: string;
    requestCopy(providerId: string): void;
  };
  catalog: ProviderRegistryEntry[];
  credentials: ProviderSettingsCredential[];
  savedProviderAccess?: {
    providerIds: string[];
    pending: boolean;
    unlock(): Promise<void>;
  };
  providerModels: Record<string, ProviderSettingsModel[]>;
  manageProviderModels: Record<string, ProviderSettingsModel[]>;
  visibleModelIds: Record<string, Set<string>>;
  loadingModelsForProviderId: string | null;
  loadingManageModelsForProviderIds: Record<string, boolean>;
  preferences: BYOKPreference | null;
  selectedProviderId: string | null;
  selectedCredentialId: string | null;
  selectedModelId: string | null;
  connectCredential(request: {
    providerId: string;
    secret: string;
    label?: string;
    config?: ProviderConnectionConfig;
    cloudStorageConsent?: BYOKCredentialConnectRequest["cloudStorageConsent"];
  }): Promise<void>;
  disconnectCredential(credential: ProviderSettingsCredential): Promise<void>;
  validateCredential(
    credential: ProviderSettingsCredential,
    mode: "format" | "live",
  ): Promise<void>;
  loadProviderModels(providerId: string): Promise<ProviderSettingsModel[]>;
  loadManageProviderModels(
    providerId: string,
    limit?: number,
  ): Promise<ProviderSettingsModel[]>;
  applySessionSelection(request: {
    providerId: string;
    credentialId?: string;
    modelId?: string;
    rememberForNewChats?: boolean;
  }): Promise<unknown>;
  toggleModelVisibility(providerId: string, modelId: string): void;
  setProviderVisibleModels(providerId: string, modelIds: string[]): void;
  visibilityUnavailableReason?: string;
  visibilitySaveError?: string;
  credentialValidationUnavailableReason?: string;
}
