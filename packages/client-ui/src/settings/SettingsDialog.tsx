import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  isLaunchSupportedProvider,
  type BYOKCredentialConnectRequest,
  type ProviderConnectionConfig,
  type ProviderRegistryEntry,
} from "@repo/shared-types";
import {
  Bot,
  CheckCircle2,
  ChevronRight,
  KeyRound,
  Plus,
  Search,
  X,
} from "lucide-react";
import type {
  ProviderSettingsPort,
  ProviderSettingsCredential as BYOKCredential,
  ProviderSettingsModel as ProviderModelOption,
} from "../provider/ProviderSettingsPort.js";
import { providerCredentialKey } from "../provider/ProviderSettingsPort.js";
import { SettingsFrame } from "./SettingsFrame.js";
import { Preferences, Shortcuts, SettingsGeneralPanel } from "./PreferencePanels.js";
import type { SettingsSection } from "./settingsCatalog.js";
import { ProviderIcon } from "../provider/ProviderIcon.js";
import { ConnectProviderChooser } from "../provider/ConnectProviderChooser.js";
import { SavedProviderAccess } from "../provider/ProviderDialog.js";
import { SettingsSwitch as Switch } from "./Switch.js";
import { formatModelDisplayName } from "../provider/modelDisplayName.js";
import type { ReactNode } from "react";

export { SettingsGeneralPanel };
export type { SettingsSection };

const DISCONNECT_TOAST_DURATION_MS = 4_000;

export interface SharedSettingsDialogProps {
  isOpen: boolean;
  initialSection?: SettingsSection;
  onClose: () => void;
  provider: ProviderSettingsPort;
  isProviderVisible?: (providerId: string) => boolean;
  generalContent?: ReactNode;
  accountContent?: ReactNode;
  browserContent?: ReactNode;
  onRestoreBrowser?: () => void;
  terminalAvailable?: boolean;
  agentConnections?: ReactNode;
  agentSetupAvailable?: boolean;
  composerSettings?: ReactNode;
  archivedContent?: ReactNode;
  mcpContent?: ReactNode;
  skillsContent?: ReactNode;
  hooksContent?: ReactNode;
  generalScopeDescription?: string;
}

type ConnectView = "overview" | "method" | "connect";

const providerAgents = new Map([
  ["openai", "Codex or OpenCode"],
  ["opencode-go", "OpenCode"],
  ["google", "Antigravity (Gemini)"],
  ["anthropic", "Claude Code"],
]);

interface DisconnectToast {
  id: number;
  providerName: string;
}

interface ConnectedProviderRow {
  providerId: string;
  displayName: string;
  credential: BYOKCredential;
}

export function SharedSettingsDialog({
  isOpen,
  initialSection = "general",
  onClose,
  provider,
  isProviderVisible = () => true,
  generalContent,
  accountContent,
  browserContent,
  onRestoreBrowser,
  terminalAvailable,
  agentConnections,
  agentSetupAvailable = Boolean(agentConnections),
  composerSettings,
  archivedContent,
  mcpContent,
  skillsContent,
  hooksContent,
  generalScopeDescription,
}: SharedSettingsDialogProps): React.ReactElement | null {
  const {
    status,
    error,
    catalog,
    credentials,
    connectCredential,
    disconnectCredential,
    manageProviderModels,
    visibleModelIds,
    loadingManageModelsForProviderIds,
    loadManageProviderModels,
    toggleModelVisibility,
    setProviderVisibleModels,
    visibilityUnavailableReason,
  } = provider;

  const [activeSection, setActiveSection] =
    useState<SettingsSection>(initialSection);
  const [connectView, setConnectView] = useState<ConnectView>("overview");
  const [connectError, setConnectError] = useState<string | null>(null);
  const [connectSuccess, setConnectSuccess] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [selectedProviderIdForConnect, setSelectedProviderIdForConnect] =
    useState<string | null>(null);
  const [isConnecting, setIsConnecting] = useState(false);
  const [disconnectingCredentialId, setDisconnectingCredentialId] = useState<
    string | null
  >(null);
  const [disconnectToasts, setDisconnectToasts] = useState<DisconnectToast[]>(
    [],
  );
  const canSetUpAgent = agentSetupAvailable && Boolean(agentConnections);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    setActiveSection(initialSection);
    if (initialSection === "connect") {
      setConnectView("overview");
      setSelectedProviderIdForConnect(null);
    }
    setConnectError(null);
    setConnectSuccess(null);
    setActionError(null);
  }, [initialSection, isOpen]);

  const connectedProviders = useMemo(
    () => buildConnectedProviderRows(catalog, [
      ...credentials,
      ...(provider.savedProviderAccess?.providerIds ?? []).map((providerId) => ({ providerId, status: "saved" })),
    ]),
    [catalog, credentials, provider.savedProviderAccess?.providerIds],
  );

  const connectedProviderIds = useMemo(
    () => new Set(connectedProviders.map(({ providerId }) => providerId)),
    [connectedProviders],
  );

  const availableProviders = useMemo(
    () =>
      catalog.filter(
        (entry) =>
          isProviderVisible(entry.providerId) &&
          isLaunchSupportedProvider(entry) &&
          entry.authModes.includes("api_key") &&
          entry.providerId !== "axis" &&
          !connectedProviderIds.has(entry.providerId),
      ),
    [catalog, connectedProviderIds, isProviderVisible],
  );

  const openConnectView = useCallback((providerId?: string) => {
    setConnectError(null);
    setConnectSuccess(null);
    setSelectedProviderIdForConnect(providerId ?? null);
    setConnectView(
      canSetUpAgent && providerId && providerAgents.has(providerId)
        ? "method"
        : "connect",
    );
  }, [canSetUpAgent]);

  const handleSectionSelect = useCallback((section: SettingsSection): void => {
    setActiveSection(section);
    setConnectView("overview");
    setSelectedProviderIdForConnect(null);
    setConnectError(null);
    setConnectSuccess(null);
  }, []);

  const returnToProviders = useCallback(() => {
    setConnectView("overview");
    setSelectedProviderIdForConnect(null);
    setConnectError(null);
  }, []);

  const openAgentSettings = () => {
    handleSectionSelect("agents");
  };

  const showDisconnectToast = useCallback((providerName: string): void => {
    const toastId = Date.now() + Math.floor(Math.random() * 1000);
    setDisconnectToasts((previous) => [
      ...previous,
      { id: toastId, providerName },
    ]);

    window.setTimeout(() => {
      setDisconnectToasts((previous) =>
        previous.filter((toast) => toast.id !== toastId),
      );
    }, DISCONNECT_TOAST_DURATION_MS);
  }, []);

  const handleDisconnect = useCallback(
    async (credential: BYOKCredential, providerName: string): Promise<void> => {
      setDisconnectingCredentialId(providerCredentialKey(credential));
      setActionError(null);
      try {
        await disconnectCredential(credential);
        showDisconnectToast(providerName);
      } catch (error) {
        setActionError(
          error instanceof Error
            ? error.message
            : "Provider could not be disconnected.",
        );
      } finally {
        setDisconnectingCredentialId(null);
      }
    },
    [disconnectCredential, showDisconnectToast],
  );

  const handleConnect = useCallback(
    async (
      providerId: string,
      secret: string,
      label?: string,
      config?: ProviderConnectionConfig,
      cloudStorageConsent?: BYOKCredentialConnectRequest["cloudStorageConsent"],
    ): Promise<void> => {
      setConnectError(null);
      setConnectSuccess(null);
      setIsConnecting(true);
      try {
        await connectCredential({
          providerId,
          secret,
          label,
          config,
          cloudStorageConsent,
        });
        setConnectSuccess("API key saved and provider connected.");
        setConnectView("overview");
        setSelectedProviderIdForConnect(null);
      } catch (connectErr) {
        setConnectError(
          connectErr instanceof Error
            ? connectErr.message
            : "Failed to connect provider key",
        );
      } finally {
        setIsConnecting(false);
      }
    },
    [connectCredential],
  );

  const dismissDisconnectToast = (toastId: number): void => {
    setDisconnectToasts((previous) =>
      previous.filter((toast) => toast.id !== toastId),
    );
  };

  if (!isOpen) {
    return null;
  }
  const visibleError = (status === "error" ? error : null) ?? actionError;

  const pendingCatalog = !catalog.length && !connectedProviders.length &&
    (status === "loading" || status === "error");

  const available = (section: SettingsSection): boolean => {
    switch (section) {
      case "account": return Boolean(accountContent);
      case "agents": return Boolean(agentConnections);
      case "archived": return Boolean(archivedContent);
      case "mcp": return Boolean(mcpContent);
      case "skills": return Boolean(skillsContent);
      case "hooks": return Boolean(hooksContent);
      case "terminal": return Boolean(terminalAvailable);
      case "browser": return Boolean(browserContent);
      default: return true;
    }
  };
  const section = available(activeSection) ? activeSection : "general";

  return createPortal(
    <SettingsFrame active={section} available={available} view={connectView}
      onSelect={handleSectionSelect} onClose={onClose} onRestoreBrowser={onRestoreBrowser}>
      {section === "general" && <>{generalContent}<SettingsGeneralPanel /></>}
      {section === "account" && accountContent}
      {section === "browser" && browserContent}
      {section === "shortcuts" && <Shortcuts skills={available("skills")} openChat={() => handleSectionSelect("chat")} />}
      {(section === "chat" || section === "files" || section === "terminal" ||
        section === "appearance" || section === "notifications") &&
        <Preferences section={section} desktop={Boolean(browserContent)} composer={composerSettings} />}
      {(section === "connect" || section === "models") && generalScopeDescription &&
        <p className="lc-settings-note">{generalScopeDescription}</p>}
      {(section === "connect" || section === "models") && visibleError && (
        <div role="alert" className="mb-5 rounded-lg border border-red-800/80 bg-red-950/30 px-4 py-3 text-sm text-red-200">
          {visibleError}
        </div>
      )}

      {section === "archived" ? archivedContent : null}

      {(section === "connect" || section === "models") && (
        <SavedProviderAccess access={provider.savedProviderAccess} />
      )}

      {section === "agents" ? agentConnections : null}

      {(section === "connect" || section === "models") && pendingCatalog && !visibleError && (
        <p className="lc-settings-note" role="status">
          {status === "loading" ? "Loading providers…" : "Provider setup is unavailable."}
        </p>
      )}
      {section === "connect" && !pendingCatalog ? (
        <SettingsConnectPanel
          connectView={connectView}
          connectError={connectError}
          connectSuccess={connectSuccess}
          catalog={catalog}
          connectedProviders={connectedProviders}
          disconnectingCredentialId={disconnectingCredentialId}
          availableProviders={availableProviders}
          isConnecting={isConnecting}
          selectedProviderIdForConnect={selectedProviderIdForConnect}
          onOpenConnectView={openConnectView}
          onBackToOverview={returnToProviders}
          onChooseMethod={openConnectView}
          onChooseApiKey={() => setConnectView("connect")}
          onOpenAgents={canSetUpAgent ? openAgentSettings : undefined}
          credentialStorage={provider.credentialStorage}
          onConnect={handleConnect}
          onDisconnect={handleDisconnect}
          onClearConnectError={() => setConnectError(null)}
        />
      ) : null}

      {section === "models" && !pendingCatalog ? (
        <SettingsModelsPanel
          catalog={catalog}
          credentials={credentials}
          providerModels={manageProviderModels}
          visibleModelIds={visibleModelIds}
          loadingProviderModelIds={loadingManageModelsForProviderIds}
          onLoadProviderModels={loadManageProviderModels}
          onToggleModelVisibility={toggleModelVisibility}
          onSetProviderVisibleModels={setProviderVisibleModels}
          visibilityUnavailableReason={visibilityUnavailableReason}
        />
      ) : null}

      {section === "mcp" && mcpContent}
      {section === "skills" && skillsContent}
      {section === "hooks" ? hooksContent : null}
      {disconnectToasts.length > 0 ? (
        <div className="pointer-events-none absolute bottom-5 right-5 z-10 flex w-[360px] max-w-[calc(100vw-2rem)] flex-col gap-2">
          {disconnectToasts.map((toast) => (
            <div
              key={toast.id}
              className="ui-surface-popover pointer-events-auto px-4 py-3 text-zinc-100"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2.5">
                  <CheckCircle2 className="mt-0.5 text-zinc-300" size={16} />
                  <div>
                    <p className="text-sm font-medium leading-tight">
                      {toast.providerName} disconnected
                    </p>
                    <p className="mt-1 text-sm text-zinc-300">
                      {toast.providerName} models are no longer available.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => dismissDisconnectToast(toast.id)}
                  className="rounded p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-300"
                  aria-label="Dismiss notification"
                >
                  <X size={14} />
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </SettingsFrame>,
    document.body,
  );
}

function SettingsConnectPanel({
  connectView,
  connectError,
  connectSuccess,
  catalog,
  connectedProviders,
  disconnectingCredentialId,
  availableProviders,
  isConnecting,
  selectedProviderIdForConnect,
  onOpenConnectView,
  onBackToOverview,
  onChooseMethod,
  onChooseApiKey,
  onOpenAgents,
  credentialStorage,
  onConnect,
  onDisconnect,
  onClearConnectError,
}: {
  connectView: ConnectView;
  connectError: string | null;
  connectSuccess: string | null;
  catalog: ProviderRegistryEntry[];
  connectedProviders: ConnectedProviderRow[];
  disconnectingCredentialId: string | null;
  availableProviders: ProviderRegistryEntry[];
  isConnecting: boolean;
  selectedProviderIdForConnect: string | null;
  onOpenConnectView: (providerId?: string) => void;
  onBackToOverview: () => void;
  onChooseMethod: (providerId: string) => void;
  onChooseApiKey: () => void;
  onOpenAgents?: () => void;
  credentialStorage?: ProviderSettingsPort["credentialStorage"];
  onConnect: React.ComponentProps<typeof ConnectProviderChooser>["onConnect"];
  onDisconnect: (
    credential: BYOKCredential,
    providerName: string,
  ) => Promise<void>;
  onClearConnectError: () => void;
}): React.ReactElement {
  const returnFocusTo = useRef<string | null>(null);
  const apiKeyChoiceRef = useRef<HTMLButtonElement>(null);
  const chosenProvider = selectedProviderIdForConnect
    ? catalog.find((provider) => provider.providerId === selectedProviderIdForConnect)
    : undefined;
  const agent = chosenProvider && providerAgents.get(chosenProvider.providerId);

  useEffect(() => {
    if (connectView === "method") apiKeyChoiceRef.current?.focus();
  }, [connectView, chosenProvider?.providerId]);

  function backToOverview() {
    returnFocusTo.current = selectedProviderIdForConnect;
    onBackToOverview();
  }

  if (connectView === "method" && chosenProvider && agent && onOpenAgents) {
    return (
      <section className="ui-surface-section overflow-hidden">
        <header className="flex items-center gap-3 border-b ui-muted-divider px-4 py-3">
          <ProviderIcon providerId={chosenProvider.providerId} />
          <div className="min-w-0 flex-1">
            <h3 className="font-semibold text-zinc-100">Connect Provider</h3>
            <p className="truncate text-sm text-zinc-400">{chosenProvider.displayName}</p>
          </div>
          <button type="button" onClick={backToOverview} className="ui-popover-item text-sm">
            Back
          </button>
        </header>
        <div className="grid gap-1 p-2">
          <button ref={apiKeyChoiceRef} type="button" onClick={onChooseApiKey} className="ui-popover-item items-center gap-3 px-3 py-2.5 text-left">
            <KeyRound size={16} aria-hidden="true" />
            <span className="grid gap-0.5">
              <span>API key</span>
              <span className="text-xs text-zinc-400">Use this provider with LegionCode Native.</span>
            </span>
          </button>
          <button type="button" onClick={onOpenAgents} className="ui-popover-item items-center gap-3 px-3 py-2.5 text-left">
            <Bot size={16} aria-hidden="true" />
            <span className="grid gap-0.5">
              <span>{agent}</span>
              <span className="text-xs text-zinc-400">View agent setup and connection status.</span>
            </span>
          </button>
        </div>
      </section>
    );
  }
  if (connectView !== "overview") {
    return (
      <div className="ui-surface-section p-4">
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-base font-semibold text-zinc-100">
            Connect Provider
          </h3>
          <button
            type="button"
            onClick={chosenProvider && agent && onOpenAgents
              ? () => onChooseMethod(chosenProvider.providerId)
              : backToOverview}
            disabled={isConnecting}
            className="rounded border border-zinc-700 px-2 py-1 text-xs text-zinc-300 transition hover:bg-zinc-800"
          >
            Back
          </button>
        </div>
        <ConnectProviderChooser
          key={selectedProviderIdForConnect ?? "provider-list"}
          catalog={catalog}
          error={connectError}
          success={connectSuccess}
          isConnecting={isConnecting}
          presentation="plain"
          showTitle={false}
          initialSelectedProviderId={selectedProviderIdForConnect ?? undefined}
          credentialStorage={credentialStorage}
          onConnect={onConnect}
          onErrorClear={onClearConnectError}
        />
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <section>
        <h3 className="mb-4 text-base font-semibold text-zinc-100">
          Connected providers
        </h3>
        <div className="ui-surface-section">
          {connectedProviders.length === 0 ? (
            <div className="px-4 py-6 text-sm text-zinc-400">
              No provider keys connected yet.
            </div>
          ) : (
            connectedProviders.map((provider, index) => (
              <div
                key={provider.providerId}
                className={`flex min-h-20 flex-wrap items-center justify-between gap-4 px-5 py-4 ${
                  index > 0 ? "border-t border-zinc-800/70" : ""
                }`}
              >
                <div className="flex min-w-[min(100%,12rem)] flex-1 items-center gap-3">
                  <ProviderIcon providerId={provider.providerId} />
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <p className="max-w-full truncate text-sm font-medium text-zinc-100">
                      {provider.displayName}
                    </p>
                    <span className="rounded border border-zinc-700 bg-zinc-800/70 px-1.5 py-0.5 text-xs text-zinc-400">
                      {provider.credential.status === "saved" ? "Saved · locked" : "API key"}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    onDisconnect(provider.credential, provider.displayName)
                  }
                  disabled={
                    disconnectingCredentialId ===
                    providerCredentialKey(provider.credential)
                  }
                  className="ml-auto shrink-0 rounded-lg px-3 py-2 text-sm text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {disconnectingCredentialId ===
                  providerCredentialKey(provider.credential)
                    ? "Disconnecting..."
                    : "Disconnect"}
                </button>
              </div>
            ))
          )}
        </div>
      </section>

      <section>
        <h3 className="mb-4 text-base font-semibold text-zinc-100">
          Available API providers
        </h3>
        <div className="ui-surface-section">
          {availableProviders.length === 0 ? (
            <div className="px-4 py-6 text-sm text-zinc-400">
              {connectedProviders.length
                ? "All available providers are already connected."
                : "No API providers are available for this workspace."}
            </div>
          ) : (
            availableProviders.map((provider, index) => (
              <div
                key={provider.providerId}
                className={`flex min-h-20 flex-wrap items-center justify-between gap-4 px-5 py-4 ${
                  index > 0 ? "border-t border-zinc-800/70" : ""
                }`}
              >
                <div className="flex min-w-[min(100%,12rem)] flex-1 items-center gap-3">
                  <ProviderIcon providerId={provider.providerId} />
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-zinc-100 [overflow-wrap:anywhere]">
                      {provider.displayName}
                    </p>
                    <p className="mt-1 truncate text-sm text-zinc-500">
                      {provider.keyFormat?.description ??
                        "Connect using your API key"}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  ref={(button) => {
                    if (button && returnFocusTo.current === provider.providerId) {
                      button.focus();
                      returnFocusTo.current = null;
                    }
                  }}
                  onClick={() => onOpenConnectView(provider.providerId)}
                  className="ml-auto inline-flex shrink-0 items-center gap-2 rounded-lg border border-zinc-700 px-3 py-1.5 text-sm text-zinc-100 transition hover:bg-zinc-800"
                >
                  <Plus size={14} />
                  Connect
                </button>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}

function SettingsModelsPanel({
  catalog,
  credentials,
  providerModels,
  visibleModelIds,
  loadingProviderModelIds,
  onLoadProviderModels,
  onToggleModelVisibility,
  onSetProviderVisibleModels,
  visibilityUnavailableReason,
}: {
  catalog: ProviderRegistryEntry[];
  credentials: BYOKCredential[];
  providerModels: Record<string, ProviderModelOption[]>;
  visibleModelIds: Record<string, Set<string>>;
  loadingProviderModelIds: Record<string, boolean>;
  onLoadProviderModels: (
    providerId: string,
    limit?: number,
  ) => Promise<ProviderModelOption[]>;
  onToggleModelVisibility: (providerId: string, modelId: string) => void;
  onSetProviderVisibleModels: (providerId: string, modelIds: string[]) => void;
  visibilityUnavailableReason?: string;
}): React.ReactElement {
  const [searchQuery, setSearchQuery] = useState("");
  const [expandedProviderIds, setExpandedProviderIds] = useState<Set<string>>(
    () => new Set(),
  );

  useEffect(() => {
    const connectedProviderIds = new Set(
      credentials.map((credential) => credential.providerId),
    );

    void Promise.allSettled(
      catalog
        .filter((entry) => connectedProviderIds.has(entry.providerId))
        .map((entry) => onLoadProviderModels(entry.providerId, 150)),
    );
  }, [catalog, credentials, onLoadProviderModels]);

  const providerGroups = useMemo(
    () =>
      buildProviderGroupsForModels(
        catalog,
        credentials,
        providerModels,
        loadingProviderModelIds,
      ),
    [catalog, credentials, loadingProviderModelIds, providerModels],
  );

  const filteredGroups = useMemo(
    () => filterModelProviderGroups(providerGroups, searchQuery),
    [providerGroups, searchQuery],
  );

  const toggleExpanded = (providerId: string): void => {
    setExpandedProviderIds((current) => {
      const next = new Set(current);
      if (next.has(providerId)) next.delete(providerId);
      else next.add(providerId);
      return next;
    });
  };

  return (
    <div className="space-y-4">
      {visibilityUnavailableReason ? (
        <p role="status" className="text-sm text-zinc-400">
          {visibilityUnavailableReason}
        </p>
      ) : null}
      <div className="relative">
        <Search
          size={16}
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-600"
          aria-hidden="true"
        />
        <input
          type="text"
          placeholder="Search models"
          value={searchQuery}
          onChange={(event) => setSearchQuery(event.target.value)}
          className="ui-input h-11 w-full pl-10 pr-3 text-sm"
        />
      </div>

      {filteredGroups.length === 0 ? (
        <div className="ui-surface-section px-4 py-8 text-center text-sm text-zinc-400">
          {searchQuery
            ? "No models match your search"
            : "No providers connected"}
        </div>
      ) : (
        <div className="space-y-1">
          {filteredGroups.map((group) => {
            const visibleSet = visibleModelIds[group.providerId];
            const filteredModels = group.filteredModels;
            const isExpanded =
              searchQuery.trim().length > 0 ||
              expandedProviderIds.has(group.providerId);
            const isProviderVisible = visibleSet
              ? visibleSet.size > 0
              : group.models.length > 0;
            const canToggleProviderVisibility = group.models.length > 0;

            return (
              <section key={group.providerId}>
                <div className="flex min-h-14 items-center gap-3 rounded-lg px-3 transition hover:bg-zinc-800/55">
                  <button
                    type="button"
                    onClick={() => toggleExpanded(group.providerId)}
                    className="flex min-w-0 flex-1 items-center gap-3 text-left"
                    aria-expanded={isExpanded}
                  >
                    <ChevronRight
                      size={14}
                      className={`shrink-0 text-zinc-600 transition-transform ${
                        isExpanded ? "rotate-90" : ""
                      }`}
                    />
                    <ProviderIcon providerId={group.providerId} />
                    <span className="truncate text-sm font-medium text-zinc-100">
                      {group.displayName}
                    </span>
                    <span className="text-xs text-zinc-600">
                      {group.isModelListLoaded
                        ? `${group.models.length} models`
                        : "Loading"}
                    </span>
                  </button>
                  <Switch
                    label={`Show ${group.displayName} models`}
                    disabled={
                      !canToggleProviderVisibility ||
                      Boolean(visibilityUnavailableReason)
                    }
                    checked={isProviderVisible}
                    onCheckedChange={() => {
                      if (isProviderVisible) {
                        onSetProviderVisibleModels(group.providerId, []);
                      } else {
                        onSetProviderVisibleModels(
                          group.providerId,
                          group.models.map((model) => model.id),
                        );
                      }
                    }}
                  />
                </div>

                {isExpanded && !group.isModelListLoaded ? (
                  <div className="ml-10 px-4 py-4 text-sm text-zinc-500">
                    Loading models...
                  </div>
                ) : isExpanded && filteredModels.length === 0 ? (
                  <div className="ml-10 px-4 py-4 text-sm text-zinc-500">
                    {searchQuery
                      ? "No models match your search"
                      : "No models available"}
                  </div>
                ) : isExpanded ? (
                  <div className="ui-surface-section ml-10 overflow-hidden">
                    {filteredModels.map((model, index) => {
                      const enabled = visibleSet
                        ? visibleSet.has(model.id)
                        : true;

                      return (
                        <label
                          key={model.id}
                          className={`flex min-h-16 items-center justify-between gap-3 px-5 py-3 ${
                            index > 0 ? "border-t border-zinc-800/50" : ""
                          }`}
                        >
                          <p className="text-sm font-medium text-zinc-200">
                            {formatModelDisplayName(model)}
                          </p>
                          <Switch
                            label={`Show ${formatModelDisplayName(model)}`}
                            checked={enabled}
                            disabled={Boolean(visibilityUnavailableReason)}
                            onCheckedChange={() =>
                              onToggleModelVisibility(
                                group.providerId,
                                model.id,
                              )
                            }
                          />
                        </label>
                      );
                    })}
                  </div>
                ) : null}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}

interface ProviderGroup {
  providerId: string;
  displayName: string;
  models: ProviderModelOption[];
  isModelListLoaded: boolean;
}

interface FilteredProviderGroup extends ProviderGroup {
  filteredModels: ProviderModelOption[];
}

function buildConnectedProviderRows(
  catalog: ProviderRegistryEntry[],
  credentials: BYOKCredential[],
): ConnectedProviderRow[] {
  const catalogById = new Map(
    catalog.map((entry) => [entry.providerId, entry]),
  );
  const firstCredentialByProvider = new Map<string, BYOKCredential>();

  for (const credential of credentials) {
    if (!firstCredentialByProvider.has(credential.providerId)) {
      firstCredentialByProvider.set(credential.providerId, credential);
    }
  }

  const rows: ConnectedProviderRow[] = [];

  for (const [providerId, credential] of firstCredentialByProvider.entries()) {
    const entry = catalogById.get(providerId);
    rows.push({
      providerId,
      displayName: entry?.displayName ?? providerId,
      credential,
    });
  }

  return rows.sort((left, right) =>
    left.displayName.localeCompare(right.displayName),
  );
}

function sortProviderModels(
  providerId: string,
  models: ProviderModelOption[],
): ProviderModelOption[] {
  if (providerId !== "openrouter") {
    return [...models].sort((left, right) =>
      left.name.localeCompare(right.name),
    );
  }

  return [...models].sort((left, right) => {
    const [leftAuthor] = left.id.split("/");
    const [rightAuthor] = right.id.split("/");
    const authorCompare = (leftAuthor ?? "").localeCompare(rightAuthor ?? "");
    if (authorCompare !== 0) {
      return authorCompare;
    }
    return left.name.localeCompare(right.name);
  });
}

function buildProviderGroupsForModels(
  catalog: ProviderRegistryEntry[],
  credentials: BYOKCredential[],
  providerModels: Record<string, ProviderModelOption[]>,
  loadingProviderModelIds: Record<string, boolean>,
): ProviderGroup[] {
  const connectedProviderIds = new Set(
    credentials.map((credential) => credential.providerId),
  );

  return catalog
    .filter(
      (entry) =>
        connectedProviderIds.has(entry.providerId) ||
        Object.prototype.hasOwnProperty.call(providerModels, entry.providerId),
    )
    .map((entry) => ({
      providerId: entry.providerId,
      displayName: entry.displayName,
      models: sortProviderModels(
        entry.providerId,
        providerModels[entry.providerId] ?? [],
      ),
      isModelListLoaded:
        Object.prototype.hasOwnProperty.call(
          providerModels,
          entry.providerId,
        ) && !loadingProviderModelIds[entry.providerId],
    }));
}

function filterModelProviderGroups(
  providerGroups: ProviderGroup[],
  searchQuery: string,
): FilteredProviderGroup[] {
  if (!searchQuery.trim()) {
    return providerGroups.map((group) => ({
      ...group,
      filteredModels: group.models,
    }));
  }

  const query = searchQuery.toLowerCase();
  return providerGroups
    .map((group) => ({
      ...group,
      filteredModels: group.models.filter(
        (model) =>
          model.name.toLowerCase().includes(query) ||
          model.id.toLowerCase().includes(query) ||
          group.displayName.toLowerCase().includes(query),
      ),
    }))
    .filter(
      (group) =>
        group.filteredModels.length > 0 ||
        group.displayName.toLowerCase().includes(query),
    );
}
