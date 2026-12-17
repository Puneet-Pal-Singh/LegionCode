import {
  getLaunchSupportedProviders,
  type ProviderConnectionConfig,
  type ProviderId,
  type ProviderRegistryEntry,
} from "@repo/shared-types";
import type { AppServerClient } from "@legioncode/sdk";
import { useEffect, useRef, useState } from "react";

type Selection = Awaited<ReturnType<AppServerClient["getProviderSelection"]>>;

interface ProviderSnapshot {
  catalog: ProviderRegistryEntry[];
  savedKeys: ReadonlySet<ProviderId>;
  selection: Selection;
}

type ProviderRead = {
  client: AppServerClient;
  snapshot: ProviderSnapshot | null;
  error?: string;
};

type Notice = { kind: "success" | "error"; text: string };

export async function loadDesktopProviderModels(client: AppServerClient, providerId: ProviderId) {
  const { models, metadata } = await client.getProviderModels(providerId);
  if (metadata.status !== "available") throw new Error("Provider model discovery is unavailable.");
  return models.filter((model) => !model.deprecated && (model.availability === undefined || model.availability === "available"));
}

export function useDesktopProviderSettings(client: AppServerClient | null, ready: boolean) {
  const [read, setRead] = useState<ProviderRead | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const current = ready && read?.client === client ? read : null;

  useEffect(() => {
    if (!client || !ready) return;
    let observing = true;
    setRead({ client, snapshot: null });
    void Promise.all([
      client.getProviderCatalog(),
      client.getProviderSelection(),
      window.desktop.credential({ operation: "list" }),
    ]).then(([entries, selection, statuses]) => {
      if (!Array.isArray(statuses)) throw new Error("Provider inventory is unavailable.");
      if (!observing) return;
      setRead({
        client,
        snapshot: {
          catalog: getLaunchSupportedProviders(entries).filter((entry) => entry.authModes.includes("api_key")),
          savedKeys: new Set(statuses.filter((status) => status.status === "present").map((status) => status.providerId)),
          selection,
        },
      });
    }).catch(() => {
      if (observing) setRead({ client, snapshot: null, error: "Provider settings could not be loaded." });
    });
    return () => { observing = false; };
  }, [client, ready, refresh]);

  function updateSnapshot(update: (snapshot: ProviderSnapshot) => ProviderSnapshot) {
    setRead((previous) => previous?.client === client && previous.snapshot
      ? { ...previous, snapshot: update(previous.snapshot) }
      : previous);
  }

  async function change(action: (client: AppServerClient, snapshot: ProviderSnapshot) => Promise<Notice>) {
    const snapshot = current?.snapshot;
    if (!client || !snapshot || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setNotice(null);
    try {
      setNotice(await action(client, snapshot));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function saveKey(
    providerId: ProviderId,
    secret: string,
    config: ProviderConnectionConfig | undefined,
    onSaved: () => void,
  ) {
    await change(async (client, snapshot) => {
      try {
        await window.desktop.credential({
          operation: "save",
          request: { providerId, apiKey: secret, ...(config ? { config } : {}) },
        });
      } catch {
        return { kind: "error", text: "The API key could not be saved. Check access to your Desktop profile and try again." };
      }

      updateSnapshot((previous) => ({ ...previous, savedKeys: new Set([...previous.savedKeys, providerId]) }));
      onSaved();
      if (snapshot.savedKeys.has(providerId) && snapshot.selection?.providerId !== providerId) {
        return { kind: "success", text: "API key replaced on this device." };
      }
      try {
        const models = await loadDesktopProviderModels(client, providerId);
        const modelId = snapshot.selection?.providerId === providerId ? snapshot.selection.modelId : undefined;
        const selectedModel = models.find((model) => model.id === modelId) ?? models[0];
        if (!selectedModel) {
          return { kind: "success", text: "API key saved. There are no available models for this provider yet." };
        }
        const selection = await client.selectProvider(providerId, selectedModel.id);
        updateSnapshot((previous) => ({ ...previous, selection }));
        return { kind: "success", text: "API key saved and model selected." };
      } catch {
        return { kind: "error", text: "The API key was saved. Choose a model to finish setting up this provider." };
      }
    });
  }

  async function chooseModel(providerId: ProviderId, modelId: string) {
    await change(async (client) => {
      try {
        const selection = await client.selectProvider(providerId, modelId);
        updateSnapshot((previous) => ({ ...previous, selection }));
        return { kind: "success", text: "Provider and model selected." };
      } catch {
        return { kind: "error", text: "The provider model selection could not be saved." };
      }
    });
  }

  async function removeKey(providerId: ProviderId) {
    await change(async (client, snapshot) => {
      try {
        await window.desktop.credential({ operation: "delete", providerId });
      } catch {
        return { kind: "error", text: "The API key could not be removed." };
      }
      updateSnapshot((previous) => ({
        ...previous,
        savedKeys: new Set([...previous.savedKeys].filter((id) => id !== providerId)),
      }));
      if (snapshot.selection?.providerId !== providerId) {
        return { kind: "success", text: "API key removed from this device." };
      }
      return clearSelection(client, "API key removed and provider selection cleared.");
    });
  }

  async function clearSelection(client: AppServerClient, success: string): Promise<Notice> {
    try {
      await client.clearProviderSelection();
      updateSnapshot((previous) => ({ ...previous, selection: null }));
      return { kind: "success", text: success };
    } catch {
      return { kind: "error", text: "The saved provider selection could not be cleared. Try again." };
    }
  }

  return {
    snapshot: current?.snapshot ?? null,
    error: current?.error,
    busy,
    notice,
    clearNotice: () => setNotice(null),
    retry: () => setRefresh((value) => value + 1),
    saveKey,
    chooseModel,
    removeKey,
    clearRoute: () => change((client) => clearSelection(client, "Provider selection cleared.")),
  };
}
