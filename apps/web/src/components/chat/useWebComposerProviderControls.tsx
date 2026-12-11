import { useEffect, useMemo, useState } from "react";
import type { ProviderId } from "@repo/shared-types";
import {
  AXIS_PROVIDER_ID,
  canShowProviderInPrimaryUi,
} from "@repo/shared-types";
import { dispatchOpenSettingsDialog } from "../../lib/settings-dialog-events.js";
import { useProviderStore } from "../../hooks/useProviderStore.js";
import { findCredentialByProviderId } from "../../lib/provider-helpers.js";
import { ProviderDialog, ModelPickerPopover } from "../provider/index.js";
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
  const [showProviderDialog, setShowProviderDialog] = useState(false);
  const [providerDialogInitialTab, setProviderDialogInitialTab] = useState<
    "connected" | "available" | "preferences" | "session" | undefined
  >(undefined);
  const [providerDialogInitialView, setProviderDialogInitialView] = useState<
    "default" | "manage-models"
  >("default");
  const [providerDialogVariant, setProviderDialogVariant] = useState<
    "full" | "connect-only" | "manage-models-only"
  >("full");
  useEffect(() => {
    if (isComposerAvailable) return;
    const frame = requestAnimationFrame(() => {
      setShowProviderDialog(false);
      setProviderDialogInitialTab(undefined);
      setProviderDialogInitialView("default");
      setProviderDialogVariant("full");
    });
    return () => cancelAnimationFrame(frame);
  }, [isComposerAvailable]);
  const {
    catalog,
    credentials,
    status,
    error: providerStoreError,
    selectedProviderId,
    selectedModelId,
    axisQuota,
    selectedModelView,
    lastResolvedConfig,
    providerModels,
    manageProviderModels,
    providerModelsMetadata,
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
  } = useProviderStore(runId, sessionId);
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
    void ensureProviderModelsFresh(selectedProviderId);
  }, [ensureProviderModelsFresh, selectedProviderId]);

  return {
    hasProviderConnection: credentials.length > 0,
    composerCommands: isComposerAvailable && !isComposerActiveRun ? [
      { name: "model", description: "Choose a model for this chat", run: () => requestPicker(n => n + 1) },
    ] : [],
    renderModelPicker: (onModelSwitchWarning: () => void) =>
      isComposerAvailable ? (
        <ModelPickerPopover
          openRequest={openRequest}
          catalog={catalog}
          credentials={credentials}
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
          selectedProviderMetadata={
            selectedProviderId
              ? (providerModelsMetadata[selectedProviderId] ?? null)
              : null
          }
          hasMoreSelectedProviderModels={
            selectedProviderId
              ? (providerModelsPage[selectedProviderId]?.hasMore ?? false)
              : false
          }
          isLoadingMoreSelectedProviderModels={
            selectedProviderId !== null &&
            loadingModelsForProviderId === selectedProviderId
          }
          isRefreshingSelectedProviderModels={
            selectedProviderId !== null &&
            refreshingModelsForProviderId === selectedProviderId
          }
          onSelectModel={async (providerId, modelId) => {
            // Model selection is scoped to the next turn. The current
            // run was already admitted with its own model and must not
            // be interrupted or rewritten when the picker changes.
            const credential = findCredentialByProviderId(
              credentials,
              providerId,
            );
            if (!credential) {
              setProviderDialogInitialTab("available");
              setProviderDialogInitialView("default");
              setProviderDialogVariant("connect-only");
              setShowProviderDialog(true);
              return "close";
            }
            if (hasMessages && !isComposerActiveRun) {
              onModelSwitchWarning();
            }
            await applySessionSelection({
              providerId,
              credentialId: credential.credentialId,
              modelId,
            });
          }}
          onSelectModelView={setModelView}
          onLoadMoreSelectedProviderModels={loadMoreProviderModels}
          onEnsureSelectedProviderModels={ensureProviderModelsFresh}
          onRefreshSelectedProviderModels={refreshProviderModels}
          onConnectProvider={() => dispatchOpenSettingsDialog("connect")}
          onManageAgents={() => dispatchOpenSettingsDialog("agents")}
          onManageModels={() => {
            setProviderDialogInitialTab("connected");
            setProviderDialogInitialView("manage-models");
            setProviderDialogVariant("manage-models-only");
            setShowProviderDialog(true);
          }}
          isLoading={isModelPickerLoading}
          isHydratingVisibleModels={isSelectedProviderModelHydrationPending}
        />
      ) : null,
    providerNotice: (
      <>
        {providerStoreError && (status === "error" || providerStoreError.startsWith("Your selected")) ? (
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
    providerDialog: (
      <ProviderDialog
        isOpen={showProviderDialog}
        onClose={() => {
          setShowProviderDialog(false);
          setProviderDialogInitialTab(undefined);
          setProviderDialogInitialView("default");
          setProviderDialogVariant("full");
        }}
        mode="composer"
        initialTab={providerDialogInitialTab}
        initialView={providerDialogInitialView}
        variant={providerDialogVariant}
      />
    ),
  };
}
