import { ModelPickerPopover, type ModelPickerReasoning } from "@legioncode/client-ui";
import { createProviderProductPolicy } from "@repo/shared-types";
import type { useDesktopHostedProviderSettings } from "./useDesktopHostedProviderSettings";

const policy = createProviderProductPolicy("production");

export function DesktopHostedModelPicker({ controls, disabled = false, onConnectProvider, onManageAgents, onManageModels, reasoning }: {
  controls: ReturnType<typeof useDesktopHostedProviderSettings>;
  disabled?: boolean;
  onConnectProvider: () => void;
  onManageAgents?: () => void;
  onManageModels: () => void;
  reasoning?: ModelPickerReasoning;
}) {
  const { provider, picker } = controls;
  const selected = provider.selectedProviderId;
  return <ModelPickerPopover
    policy={policy}
    catalog={provider.catalog}
    credentials={provider.credentials}
    providerModels={provider.providerModels}
    visibleModelIds={provider.visibleModelIds}
    selectedProviderId={selected}
    selectedModelId={provider.selectedModelId}
    getProviderPage={id => ({
      hasMore: picker.pages[id]?.page.hasMore,
      busy: picker.loadingModels[id],
    })}
    onSelectModel={controls.selectModel}
    onLoadMoreSelectedProviderModels={picker.loadMore}
    onEnsureSelectedProviderModels={picker.ensureModels}
    onRefreshSelectedProviderModels={picker.refreshModels}
    onConnectProvider={onConnectProvider}
    onManageAgents={onManageAgents}
    onManageModels={onManageModels}
    reasoning={reasoning}
    isLoading={provider.status === "loading"}
    disabled={disabled || provider.status !== "ready"}
  />;
}
