import { canShowProviderInPrimaryUi, type ProviderProductPolicy } from "@repo/shared-types";
import type { ChatBuilder } from "../harness/team/TeamPlanner.js";
import { formatModelDisplayName } from "../provider/modelDisplayName.js";
import type { ProviderSettingsPort } from "../provider/ProviderSettingsPort.js";
import { isProviderModelAvailable } from "../provider/providerModelAvailability.js";

type NativePicker = Pick<ProviderSettingsPort,
  "catalog" | "credentials" | "selectedCredentialId" | "providerModels" | "visibleModelIds"
> & {
  applySessionSelection(request: { providerId: string; credentialId: string; modelId: string }): Promise<unknown>;
};

export function nativeChatBuilders(policy: ProviderProductPolicy, picker: NativePicker): readonly ChatBuilder[] {
  return picker.catalog.flatMap(({ providerId, displayName }) => {
    if (!canShowProviderInPrimaryUi(policy, providerId)) return [];
    const connected = picker.credentials.filter(key => key.providerId === providerId && key.status === "connected");
    const credentialId = (connected.find(key => key.credentialId === picker.selectedCredentialId) ?? connected[0])?.credentialId;
    if (!credentialId) return [];

    const visible = picker.visibleModelIds[providerId];
    return (picker.providerModels[providerId] ?? [])
      .filter(model => isProviderModelAvailable(model) && visible?.has(model.id) !== false)
      .map(model => ({
        key: JSON.stringify([providerId, credentialId, model.id]),
        label: displayName + " · " + formatModelDisplayName(model),
        source: providerId,
        accountId: credentialId,
        modelId: model.id,
        async select() {
          // Pin the displayed account even if the picker changes while setup is open.
          await picker.applySessionSelection({ providerId, credentialId, modelId: model.id });
        },
      }));
  });
}
