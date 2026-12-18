/**
 * Connect Provider Chooser - Searchable Provider Selection
 *
 * Provides a search-first UX for discovering providers and a focused
 * API-key step for connecting a selected provider.
 */

import React, { useMemo, useState, useRef, useEffect } from "react";
import { Search, AlertCircle, CheckCircle, ArrowLeft, HardDrive, LockKeyhole } from "lucide-react";
import {
  CLOUD_PROVIDER_KEY_STORAGE_CONSENT,
  type CloudflareAIGatewayConnectionConfig,
  type CloudflareAIConnectionConfig,
  type CloudflareWorkersAIConnectionConfig,
  type ProviderConnectionConfig,
  type ProviderRegistryEntry,
} from "@repo/shared-types";
import { ProviderIcon } from "./ProviderIcon.js";

/**
 * Props for ConnectProviderChooser
 */
export interface ConnectProviderChooserProps {
  /** Catalog filtered by the client’s provider visibility policy. */
  catalog: ProviderRegistryEntry[];
  onConnect: (
    providerId: string,
    secret: string,
    label?: string,
    config?: ProviderConnectionConfig,
    cloudStorageConsent?: typeof CLOUD_PROVIDER_KEY_STORAGE_CONSENT,
  ) => Promise<void>;
  isConnecting?: boolean;
  error?: string | null;
  errorRecovery?: { message: string; remediation: string } | null;
  success?: string | null;
  onBackToProviders?: () => void;
  onErrorClear?: () => void;
  presentation?: "card" | "plain";
  showTitle?: boolean;
  inlineAgent?: boolean;
  initialSelectedProviderId?: string;
  credentialStorage?: "device" | "cloud";
}

/**
 * Provider details with formatted display
 */
interface ProviderOption {
  entry: ProviderRegistryEntry;
  displayName: string;
}

const PROVIDER_DESCRIPTIONS: Record<string, string> = {
  anthropic: "Claude models",
  "cloudflare-ai": "Workers AI and AI Gateway",
  "cloudflare-workers-ai": "Workers-hosted AI models",
  "cloudflare-ai-gateway": "Unified AI Gateway model routing",
  google: "Gemini models",
  groq: "Fast hosted inference",
  openai: "GPT and reasoning models",
  openrouter: "Models from multiple providers",
  "together-ai": "Open-source hosted models",
};

/**
 * ConnectProviderChooser Component
 */
export function ConnectProviderChooser({
  catalog,
  onConnect,
  isConnecting = false,
  error = null,
  errorRecovery = null,
  success = null,
  onBackToProviders,
  onErrorClear,
  presentation = "card",
  showTitle = true,
  inlineAgent = false,
  initialSelectedProviderId,
  credentialStorage,
}: ConnectProviderChooserProps): React.ReactElement {
  const providerOptions = useMemo((): ProviderOption[] => {
    return catalog.map((entry) => ({ entry, displayName: entry.displayName }));
  }, [catalog]);
  const initialProviderId =
    initialSelectedProviderId &&
    providerOptions.some(
      (option) => option.entry.providerId === initialSelectedProviderId,
    )
      ? initialSelectedProviderId
      : null;
  const [view, setView] = useState<"providers" | "credentials">(
    initialProviderId ? "credentials" : "providers",
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedProviderId, setSelectedProviderId] = useState<string | null>(
    initialProviderId,
  );
  const [apiSecret, setApiSecret] = useState("");
  const [cloudflareRouteMode, setCloudflareRouteMode] =
    useState<CloudflareAIConnectionConfig["routeMode"]>("workers-ai-direct");
  const [cloudflareAccountId, setCloudflareAccountId] = useState("");
  const [cloudflareGatewayId, setCloudflareGatewayId] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);
  const firstField = useRef<HTMLInputElement>(null);
  const storageId = React.useId();

  const filteredProviders = useMemo((): ProviderOption[] => {
    if (!searchQuery.trim()) {
      return providerOptions;
    }

    const query = searchQuery.toLowerCase();
    return providerOptions.filter(
      (option) =>
        option.displayName.toLowerCase().includes(query) ||
        option.entry.providerId.toLowerCase().includes(query),
    );
  }, [providerOptions, searchQuery]);

  const selectedProvider = selectedProviderId
    ? catalog.find((provider) => provider.providerId === selectedProviderId)
    : null;

  const resetCloudflareFields = React.useCallback((): void => {
    setCloudflareRouteMode("workers-ai-direct");
    setCloudflareAccountId("");
    setCloudflareGatewayId("");
  }, []);

  const handleSelectProvider = React.useCallback(
    (providerId: string): void => {
      setSelectedProviderId(providerId);
      setView("credentials");
      setApiSecret("");
      resetCloudflareFields();
      if (onErrorClear) {
        onErrorClear();
      }
    },
    [onErrorClear, resetCloudflareFields],
  );

  const handleBackToProviders = (): void => {
    setView("providers");
    setApiSecret("");
    resetCloudflareFields();
    if (onErrorClear) {
      onErrorClear();
    }
  };

  const isCloudflareSelected =
    selectedProviderId === "cloudflare-ai" ||
    selectedProviderId === "cloudflare-workers-ai" ||
    selectedProviderId === "cloudflare-ai-gateway";
  const isLegacyCloudflareSelected = selectedProviderId === "cloudflare-ai";
  const isGatewayRoute =
    selectedProviderId === "cloudflare-ai-gateway" ||
    (isLegacyCloudflareSelected && cloudflareRouteMode === "ai-gateway");
  const isCredentialFormComplete =
    !isCloudflareSelected ||
    (cloudflareAccountId.trim().length > 0 &&
      (!isGatewayRoute || cloudflareGatewayId.trim().length > 0));

  const savesToCloud = credentialStorage === "cloud";
  const canSubmit =
    !isConnecting &&
    apiSecret.trim().length > 0 &&
    isCredentialFormComplete;

  const buildConnectionConfig = ():
    | CloudflareAIConnectionConfig
    | CloudflareWorkersAIConnectionConfig
    | CloudflareAIGatewayConnectionConfig
    | undefined => {
    if (!isCloudflareSelected) {
      return undefined;
    }
    const gatewayId = cloudflareGatewayId.trim();
    if (selectedProviderId === "cloudflare-workers-ai") {
      return {
        providerId: "cloudflare-workers-ai" as const,
        accountId: cloudflareAccountId.trim(),
      };
    }
    if (selectedProviderId === "cloudflare-ai-gateway") {
      return {
        providerId: "cloudflare-ai-gateway" as const,
        accountId: cloudflareAccountId.trim(),
        gatewayId,
      };
    }
    return {
      providerId: "cloudflare-ai",
      accountId: cloudflareAccountId.trim(),
      gatewayId: isGatewayRoute && gatewayId ? gatewayId : undefined,
      routeMode: cloudflareRouteMode,
    };
  };

  const handleSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();

    if (!selectedProviderId || !canSubmit) {
      return;
    }

    try {
      const config = buildConnectionConfig();
      if (savesToCloud) {
        await onConnect(selectedProviderId, apiSecret, undefined, config, CLOUD_PROVIDER_KEY_STORAGE_CONSENT);
      } else if (config) {
        await onConnect(selectedProviderId, apiSecret, undefined, config);
      } else {
        await onConnect(selectedProviderId, apiSecret);
      }
      resetCloudflareFields();
    } catch {
      // Error handled by parent and displayed
    } finally {
      setApiSecret("");
    }
  };

  useEffect(() => {
    if (view === "providers" && searchInputRef.current) {
      searchInputRef.current.focus();
    } else if (view === "credentials") {
      firstField.current?.focus();
    }
  }, [view]);

  const sectionLabelClassName =
    presentation === "plain"
      ? "mb-2 block text-sm font-medium text-neutral-500"
      : "mb-3 block text-xs font-medium uppercase tracking-wide text-neutral-400";
  const rootClassName =
    presentation === "plain"
      ? "space-y-5 text-neutral-100"
      : "space-y-5 rounded-xl border border-neutral-700 bg-neutral-900 p-4 text-neutral-100";
  const keyInputId = selectedProvider
    ? `${selectedProvider.providerId}-api-key`
    : "api-key";

  return (
    <div className={view === "credentials" && !inlineAgent && presentation === "plain" ? "lc-key-setup" : rootClassName}>
      {showTitle && (
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">Connect provider</h3>
        </div>
      )}

      {error && !errorRecovery && (
        <p role="alert" className="text-sm text-red-300">
          Couldn’t confirm the key was saved. Check your saved keys in Providers before trying again.
        </p>
      )}
      {error && errorRecovery && (
        <div role="alert" className="rounded-lg border border-red-800 bg-red-950/30 p-3 space-y-1">
          <div className="flex items-start gap-2">
            <AlertCircle size={16} className="text-red-400 shrink-0 mt-0.5" />
            <div className="text-sm">
              <p className="font-medium text-red-200">
                {errorRecovery.message}
              </p>
              <p className="mt-1 text-xs text-red-300">
                {errorRecovery.remediation}
              </p>
            </div>
          </div>
        </div>
      )}

      {success && (
        <div role="status" aria-live="polite" className="flex items-start gap-2 rounded-lg border border-green-900 bg-green-950/30 p-3">
          <CheckCircle size={16} className="text-green-400 shrink-0 mt-0.5" />
          <p className="text-sm text-green-200">{success}</p>
        </div>
      )}

      {view === "providers" && (
        <div className="space-y-4">
          <div>
            <label className="sr-only" htmlFor="provider-search">
              Find provider
            </label>
            <div className="relative">
              <Search
                size={16}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-500"
              />
              <input
                id="provider-search"
                ref={searchInputRef}
                type="text"
                placeholder="Search providers"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className={`ui-input h-11 w-full bg-black/20 pl-9 pr-3 text-sm ${
                  error ? "border-red-700 bg-red-950/20" : ""
                }`}
              />
            </div>
          </div>

          <div>
            <p className={sectionLabelClassName}>
              {searchQuery.trim() ? "Matches" : "Popular"}
            </p>

            {filteredProviders.length === 0 ? (
              <div className="px-1 py-6 text-center">
                <p className="text-sm text-neutral-500">
                  {searchQuery
                    ? "No providers match your search"
                    : "No providers available"}
                </p>
              </div>
            ) : (
              <div className="max-h-[28rem] space-y-1 overflow-y-auto">
                {filteredProviders.map((option) => (
                  <button
                    key={option.entry.providerId}
                    onClick={() =>
                      handleSelectProvider(option.entry.providerId)
                    }
                    type="button"
                    disabled={isConnecting}
                    className="grid min-h-14 w-full grid-cols-[2rem_minmax(0,1fr)] items-center gap-3 rounded-md px-3 py-2 text-left transition-colors hover:bg-neutral-800/70 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <ProviderIcon providerId={option.entry.providerId} />
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-neutral-100">
                        {option.displayName}
                      </span>
                      <span className="mt-0.5 block truncate text-sm text-neutral-500">
                        {PROVIDER_DESCRIPTIONS[option.entry.providerId] ??
                          "Connect with an API key"}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {view === "credentials" && selectedProvider && (
        <form onSubmit={handleSubmit} className="lc-key-form">
          {(!inlineAgent || catalog.length > 1) && (
            <button type="button" className="lc-key-back" aria-label="Back to providers"
              onClick={onBackToProviders ?? handleBackToProviders} disabled={isConnecting}>
              <ArrowLeft size={15} aria-hidden /> Providers
            </button>
          )}

          {!inlineAgent && (
            <h3 className="lc-key-heading">
              <ProviderIcon providerId={selectedProvider.providerId} />
              {selectedProvider.displayName}
            </h3>
          )}

          {isLegacyCloudflareSelected && (
            <div className="lc-segmented" role="group" aria-label="Cloudflare route">
              {([
                { value: "workers-ai-direct", label: "Workers AI" },
                { value: "ai-gateway", label: "AI Gateway" },
              ] as const).map(({ value, label }) => (
                <button key={value} type="button" disabled={isConnecting}
                  aria-pressed={cloudflareRouteMode === value}
                  onClick={() => setCloudflareRouteMode(value)}>
                  {label}
                </button>
              ))}
            </div>
          )}

          {isCloudflareSelected && (
            <div className="lc-key-fields">
              <label>
                Account ID
                <input ref={firstField} type="text" required disabled={isConnecting}
                  autoComplete="off" spellCheck={false} placeholder="Cloudflare account ID"
                  value={cloudflareAccountId}
                  onChange={event => { setCloudflareAccountId(event.target.value); onErrorClear?.(); }} />
              </label>
              {isGatewayRoute && (
                <label>
                  Gateway name
                  <input type="text" required disabled={isConnecting}
                    autoComplete="off" spellCheck={false} placeholder="my-gateway"
                    value={cloudflareGatewayId}
                    onChange={event => { setCloudflareGatewayId(event.target.value); onErrorClear?.(); }} />
                </label>
              )}
            </div>
          )}

          <label htmlFor={keyInputId}>
            <span>
              {inlineAgent && selectedProvider.displayName + " "}
              {isCloudflareSelected ? "API token" : "API key"}
            </span>
            <input id={keyInputId} ref={isCloudflareSelected ? undefined : firstField}
              type="password" autoComplete="off" spellCheck={false}
              placeholder={selectedProvider.keyFormat?.prefix
                ? selectedProvider.keyFormat.prefix + "…"
                : isCloudflareSelected ? "Paste your token" : "Paste your API key"}
              required disabled={isConnecting} value={apiSecret}
              aria-label={selectedProvider.displayName + (isCloudflareSelected ? " API token" : " API key")}
              aria-describedby={credentialStorage ? storageId : undefined}
              onChange={event => { setApiSecret(event.target.value); onErrorClear?.(); }} />
          </label>
          {isCloudflareSelected && selectedProvider.keyFormat?.description && (
            <p className="lc-key-hint">{selectedProvider.keyFormat.description}</p>
          )}

          <div className="lc-key-footer">
            {credentialStorage && (
              <p id={storageId}>
                {savesToCloud
                  ? <><LockKeyhole size={14} aria-hidden /> Encrypted and saved in this Cloud workspace for Web and Desktop.</>
                  : <><HardDrive size={14} aria-hidden /> Stored unencrypted on this device. Your OS account controls access.</>}
              </p>
            )}
            <button type="submit" disabled={!canSubmit}>
              {isConnecting ? "Saving…" : "Save"}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
