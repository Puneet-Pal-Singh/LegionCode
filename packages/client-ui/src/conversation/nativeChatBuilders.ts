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

export function nativeChatBuilders(policy: ProviderProductPolicy, picker: NativePicker) {
  return picker.catalog.flatMap(({ providerId, displayName }) => {
    if (!canShowProviderInPrimaryUi(policy, providerId)) return [];
    const connected = picker.credentials.filter(key => key.providerId === providerId && key.status === "connected");
    const visible = picker.visibleModelIds[providerId];
    const models = (picker.providerModels[providerId] ?? [])
      .filter(model => isProviderModelAvailable(model) && visible?.has(model.id) !== false);

    return connected.flatMap(({ credentialId, admissionId, label, keyFingerprint }, index) => {
      if (!credentialId) return [];
      const suffix = keyFingerprint ? " · " + keyFingerprint.slice(0, 8) : "";
      const account = (label?.trim() || "Account") + (connected.length > 1 ? " #" + (index + 1) : "") + suffix;
      return models.map(model => ({
        key: JSON.stringify([providerId, credentialId, model.id]),
        label: [displayName, formatModelDisplayName(model), account].join(" · "),
        source: providerId,
        accountId: credentialId,
        account,
        admissionId,
        modelId: model.id,
        async select() {
          await picker.applySessionSelection({ providerId, credentialId, modelId: model.id });
        },
      } satisfies ChatBuilder));
    });
  });
}
