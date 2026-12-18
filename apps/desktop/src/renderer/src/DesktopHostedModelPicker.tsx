import { ModelPickerPopover, type ModelPickerReasoning } from "@legioncode/client-ui";
import { createProviderProductPolicy } from "@repo/shared-types";
import type { useDesktopHostedProviderSettings } from "./useDesktopHostedProviderSettings";

const policy = createProviderProductPolicy("production");

export function DesktopHostedModelPicker({ openRequest, controls, disabled = false, onConnectProviderById, onConnectProvider, onManageAgents, onManageModels, reasoning }: {
  openRequest?: number;
  controls: ReturnType<typeof useDesktopHostedProviderSettings>;
  disabled?: boolean;
  onConnectProviderById: (id: string) => void;
  onConnectProvider: () => void;
  onManageAgents?: () => void;
  onManageModels: () => void;
  reasoning?: ModelPickerReasoning;
}) {
  const { provider, picker } = controls;
  const connected = provider.credentials.filter(key => key.status === "connected");
  const selected = connected.some(key => key.providerId === provider.selectedProviderId &&
    key.credentialId === provider.selectedCredentialId) ? provider.selectedProviderId : null;
  return <ModelPickerPopover
    key={provider.credentialScopeKey}
    onConnectProviderById={onConnectProviderById}
    openRequest={openRequest}
    policy={policy}
    catalog={provider.catalog}
    deviceKeys={provider.deviceKeys}
    credentials={connected}
    providerModels={provider.providerModels}
    visibleModelIds={provider.visibleModelIds}
    selectedProviderId={selected}
    selectedModelId={selected ? provider.selectedModelId : null}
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
    disabled={disabled}
  />;
}
