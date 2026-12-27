import { useEffect, useMemo, useState } from "react";
import { ChatInputBar, isProviderModelAvailable } from "@legioncode/client-ui";
import type { ProviderId } from "@repo/shared-types";
import {
  AXIS_PROVIDER_ID,
  canShowProviderInPrimaryUi,
} from "@repo/shared-types";
import { dispatchOpenSettingsDialog } from "../../lib/settings-dialog-events.js";
import { isConnectedCredential } from "../../services/provider/ProviderStore.js";
import { useProviderStore } from "../../hooks/useProviderStore.js";
import { findCredentialByProviderId } from "../../lib/provider-helpers.js";
import { ModelPickerPopover } from "../provider/index.js";
import { resolveWebProviderProductPolicy } from "../../lib/provider-product-policy";
import { isProviderModelBootstrapLoading } from "../../lib/provider-model-bootstrap-loading.js";
import { useSelectedProviderModelHydration } from "../agent/hooks/useSelectedProviderModelHydration.js";
import { useReasoningEffortSelection } from "./useReasoningEffortSelection.js";

const WEB_PROVIDER_POLICY = resolveWebProviderProductPolicy();

export function useWebComposerProviderControls({
  runId,
  sessionId,
  onModelSelect,
  hasMessages = false,
  isComposerActiveRun,
  isComposerAvailable = true,
}: {
  runId?: string;
  sessionId: string;
  onModelSelect?: (providerId: ProviderId, modelId: string) => void;
  hasMessages?: boolean;
  isComposerActiveRun: boolean;
  isComposerAvailable?: boolean;
}) {
  const [openRequest, requestPicker] = useState(0);
  const store = useProviderStore(runId, sessionId);
  const openProviderSettings = () => dispatchOpenSettingsDialog("connect");
  const manageAgents = () => dispatchOpenSettingsDialog("agents");
  const manageModels = () => dispatchOpenSettingsDialog("models");
  const {
    catalog,
    credentials: savedKeys,
    status,
    error: providerStoreError,
    selectedProviderId: storedProviderId,
    selectedCredentialId,
    selectedModelId: storedModelId,
    axisQuota,
    selectedModelView,
    lastResolvedConfig,
    providerModels,
    manageProviderModels,
    providerModelsPage,
    visibleModelIds,
    loadingModelsForProviderId,
    loadingManageModelsForProviderIds,
    refreshingModelsForProviderId,
    loadManageProviderModels,
    loadMoreProviderModels,
    ensureProviderModelsFresh,
    refreshProviderModels,
    setModelView,
    applySessionSelection,
  } = store;
  const credentials = useMemo(() => savedKeys.filter(isConnectedCredential), [savedKeys]);
  const missingKey = Boolean(storedProviderId && selectedCredentialId && storedProviderId !== AXIS_PROVIDER_ID &&
    !credentials.some(key => key.providerId === storedProviderId && key.credentialId === selectedCredentialId));
  const selectedProviderId = missingKey ? null : storedProviderId;
  const selectedModelId = missingKey ? null : storedModelId;
  const isModelPickerLoading = useMemo(
    () =>
      isProviderModelBootstrapLoading({
        status,
        providerModels,
        selectedProviderId,
      }),
    [status, providerModels, selectedProviderId],
  );
  const { isSelectedProviderModelHydrationPending } = useSelectedProviderModelHydration({
    selectedProviderId,
    providerModels,
    visibleModelIds,
    manageProviderModels: manageProviderModels ?? {},
    loadingManageModelsForProviderIds,
    loadManageProviderModels,
  });
  const selectedModel = selectedProviderId
    ? (providerModels[selectedProviderId]?.find(
        (model) => model.id === selectedModelId,
      ) ??
      manageProviderModels?.[selectedProviderId]?.find(
        (model) => model.id === selectedModelId,
      ))
    : undefined;
  const reasoningSelection = useReasoningEffortSelection(
    selectedProviderId,
    selectedModelId,
  );
  const reasoningEfforts = selectedModel?.capabilities?.reasoningEfforts;

  useEffect(() => {
    if (!onModelSelect || !lastResolvedConfig) {
      return;
    }
    onModelSelect(lastResolvedConfig.providerId, lastResolvedConfig.modelId);
  }, [lastResolvedConfig, onModelSelect]);

  useEffect(() => {
    if (!selectedProviderId) {
      return;
    }
    void ensureProviderModelsFresh(selectedProviderId).catch(() => undefined);
  }, [ensureProviderModelsFresh, selectedProviderId]);

  return {
    openProviderSettings,
    credentialScopeKey: store.credentialScopeKey,
    routeConfirmed: !!lastResolvedConfig && lastResolvedConfig.providerId === selectedProviderId &&
      lastResolvedConfig.modelId === selectedModelId && lastResolvedConfig.credentialId === selectedCredentialId,
    teamBuilders: useMemo(() => status === "ready" && isComposerAvailable && !isComposerActiveRun
      ? ChatInputBar.nativeBuilders(WEB_PROVIDER_POLICY, {
          catalog, credentials, selectedCredentialId, providerModels, visibleModelIds, applySessionSelection,
        })
      : undefined, [status, isComposerAvailable, isComposerActiveRun, catalog, credentials, selectedCredentialId,
        providerModels, visibleModelIds, applySessionSelection]),
    teamLead: selectedProviderId && selectedModelId && selectedCredentialId ? {
      source: selectedProviderId, modelId: selectedModelId, accountId: selectedCredentialId,
      admissionId: credentials.find(key => key.providerId === selectedProviderId && key.credentialId === selectedCredentialId)?.admissionId,
    } : undefined,
    loadingCloudProviders: status === "loading",
    hasProviderConnection: credentials.length > 0,
    readyForSetup: status === "ready" && Boolean(selectedProviderId && selectedModelId && selectedModel &&
      isProviderModelAvailable(selectedModel) && visibleModelIds[selectedProviderId]?.has(selectedModelId) !== false &&
      credentials.some(key => key.providerId === selectedProviderId && key.credentialId === selectedCredentialId))
      && !isModelPickerLoading && !isSelectedProviderModelHydrationPending,
    composerCommands: isComposerAvailable && !isComposerActiveRun ? [
      { name: "model", description: "Choose a model for this chat", run: () => requestPicker(n => n + 1) },
    ] : [],
    renderModelPicker: (onModelSwitchWarning: () => void) =>
      isComposerAvailable ? (
        <ModelPickerPopover
          key={store.credentialScopeKey}
          openRequest={openRequest}
          catalog={catalog}
          credentials={credentials}
          hasSavedProviders={savedKeys.length > 0}
          onRefreshProviders={store.refreshProviders}
          emptyProviderMessage={
            status === "error" ? "Couldn’t load Cloud providers. Reopen the picker to retry."
              : status === "idle" ? "Choose a Cloud project to load providers."
              : "Connect a provider here, or choose Use in Cloud in Desktop’s provider settings."
          }
          providerModels={providerModels}
          visibleModelIds={visibleModelIds}
          selectedProviderId={selectedProviderId}
          selectedModelId={selectedModelId}
          reasoning={
            reasoningEfforts?.length
              ? {
                  ...reasoningSelection,
                  efforts: reasoningEfforts,
                  disabled: isComposerActiveRun,
                }
              : undefined
          }
          selectedModelView={selectedModelView}
          getProviderPage={id => ({
            hasMore: providerModelsPage[id]?.hasMore,
            busy: loadingModelsForProviderId === id || refreshingModelsForProviderId === id,
          })}
          onSelectModel={async (providerId, modelId) => {
            // Model selection is scoped to the next turn. The current
            // run was already admitted with its own model and must not
            // be interrupted or rewritten when the picker changes.
            const credential = credentials.find(item =>
              item.providerId === providerId && item.credentialId === selectedCredentialId
            ) ?? findCredentialByProviderId(credentials, providerId);
            if (!credential) {
              openProviderSettings();
              return "close";
            }
            if (hasMessages && !isComposerActiveRun) {
              onModelSwitchWarning();
            }
            await applySessionSelection({
              providerId,
              credentialId: credential.credentialId,
              modelId,
              rememberForNewChats: true,
            });
          }}
          onSelectModelView={setModelView}
          onLoadMoreSelectedProviderModels={loadMoreProviderModels}
          onEnsureSelectedProviderModels={ensureProviderModelsFresh}
          onRefreshSelectedProviderModels={refreshProviderModels}
          onConnectProvider={openProviderSettings}
          onManageAgents={manageAgents}
          onManageModels={manageModels}
          isLoading={isModelPickerLoading}
          isHydratingVisibleModels={isSelectedProviderModelHydrationPending}
        />
      ) : null,
    providerNotice: (
      <>
        {missingKey && status === "ready" ? (
          <div role="alert" className="mt-2 text-xs text-amber-200">The selected key is unavailable. Choose a connected provider and model.</div>
        ) : providerStoreError && (status === "error" || providerStoreError.startsWith("Your selected")) ? (
          <div role="alert" className="mt-2 text-xs text-amber-200">
            {providerStoreError}
          </div>
        ) : null}
      </>
    ),
    providerQuota:
      selectedProviderId === AXIS_PROVIDER_ID &&
      axisQuota &&
      canShowProviderInPrimaryUi(WEB_PROVIDER_POLICY, AXIS_PROVIDER_ID) ? (
        <span
          className="rounded border border-white/10 bg-white/5 px-1.5 py-0.5 text-xs font-medium text-zinc-300"
          title={`Axis daily usage resets at ${new Date(axisQuota.resetsAt).toLocaleString()}`}
        >
          Axis {axisQuota.used}/{axisQuota.limit}
        </span>
      ) : null,
  };
}
