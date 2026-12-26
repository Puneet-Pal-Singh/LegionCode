import type { BYOKCredential, ProviderRegistryEntry } from "@repo/shared-types";

interface ConnectedProviderModelPreloaderInput {
  readonly catalog: readonly ProviderRegistryEntry[];
  readonly credentials: readonly BYOKCredential[];
  readonly selectedProviderId: string | null;
  readonly selectedModelId: string | null;
  readonly visibleModelIds: Readonly<Record<string, ReadonlySet<string>>>;
  readonly loadPickerModels: (providerId: string) => Promise<readonly { id: string }[]>;
  readonly loadManageModels: (providerId: string) => Promise<unknown>;
  readonly isCurrent: () => boolean;
}

/**
 * Start the selected picker first. The full settings inventory is loaded on
 * demand, except when the picker lacks a selected or explicitly visible model.
 */
export async function preloadConnectedProviderModels(
  input: ConnectedProviderModelPreloaderInput,
): Promise<void> {
  const visibleProviders = new Set(
    input.catalog.map((provider) => provider.providerId),
  );
  const connectedProviderIds = [
    ...new Set(
      input.credentials
        .filter(
          (credential) =>
            credential.status === "connected" &&
            credential.deletedAt === null &&
            visibleProviders.has(credential.providerId),
        )
        .map((credential) => credential.providerId),
    ),
  ];

  const selected = input.selectedProviderId;
  if (selected && connectedProviderIds.includes(selected)) {
    connectedProviderIds.splice(connectedProviderIds.indexOf(selected), 1);
    connectedProviderIds.unshift(selected);
  }
  await Promise.allSettled(
    connectedProviderIds.map(async (providerId) => {
      if (!input.isCurrent()) {
        return;
      }
      const [picker] = await Promise.allSettled([input.loadPickerModels(providerId)]);
      if (!input.isCurrent()) return;
      if (picker.status === "fulfilled") {
        const visible = input.visibleModelIds[providerId];
        const model = providerId === selected ? input.selectedModelId : null;
        if (!visible?.size && !model) return;
        const available = new Set(picker.value.map(({ id }) => id));
        if ((!model || available.has(model)) &&
            (!visible || [...visible].every((id) => available.has(id)))) return;
      }
      // Keep the fallback for a failed picker read.
      await input.loadManageModels(providerId);
    }),
  );
}
