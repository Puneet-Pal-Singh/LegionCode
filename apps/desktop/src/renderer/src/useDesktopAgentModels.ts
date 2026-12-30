import { harnessLabels, type ModelPickerHarness } from "@legioncode/client-ui";
import type { AppServerClient } from "@legioncode/sdk";
import type {
  HarnessInstanceStatus, HarnessNextSelection, HarnessSelectionResponse,
} from "@repo/platform-protocol";
import { useEffect, useMemo, useState } from "react";

export function selectionKey(selection: HarnessNextSelection | null) {
  return selection ? JSON.stringify([
    selection.harness, selection.instanceId, selection.connectionId, selection.modelId,
  ]) : "native";
}

function accountKey({ harness, instanceId, connectionId }: HarnessInstanceStatus | HarnessNextSelection) {
  return JSON.stringify([harness, instanceId, connectionId]);
}

const pickerOrder = ["codex", "opencode", "claude", "antigravity"];

type Choice = { selection: HarnessNextSelection; label: string };
type Account = { instance: HarnessInstanceStatus; label: string; choices: Choice[]; reason?: string };

async function readAccount(client: AppServerClient, instance: HarnessInstanceStatus): Promise<Account> {
  const { workspaceId, environmentId, instanceId, connectionId, harness } = instance;
  const label = [harnessLabels[harness], instance.accountLabel,
    instance.capabilities.experimental && "Experimental"].filter(Boolean).join(" · ");
  const unavailable = (reason: string): Account => ({ instance, label, choices: [], reason });
  if (instance.state !== "ready" || !connectionId) {
    return unavailable(instance.reason || (instance.state === "ready"
      ? "Connect an account" : instance.state.replaceAll("_", " ")));
  }
  try {
    const models = await client.getHarnessModels({ workspaceId, environmentId, instanceId, connectionId });
    if (models.workspaceId !== workspaceId || models.environmentId !== environmentId ||
        models.instanceId !== instanceId || models.connectionId !== connectionId) {
      return unavailable("Could not verify this account’s models");
    }
    if (models.availability !== "available" || !models.models.length) {
      return unavailable(models.reason || "No models available");
    }
    return { instance, label, choices: models.models.map(model => ({
      label: model.label,
      selection: { harness, instanceId, connectionId, modelId: model.id },
    })) };
  } catch {
    return unavailable("Could not load models. Refresh agents to retry.");
  }
}

// Discovery failure must leave the independent Native provider picker usable.
export function useDesktopAgentModels(
  client: AppServerClient, saved: HarnessSelectionResponse | null, providerRevision: number,
) {
  const [result, setResult] = useState<{
    saved: HarnessSelectionResponse; providerRevision: number; accounts: Account[]; error?: string;
  }>();
  useEffect(() => {
    if (!saved) return;
    let active = true;
    const { workspaceId, environmentId } = saved;
    void client.getHarnessStatus({ workspaceId, environmentId }).then(async ({ instances }) => {
      if (!active) return;
      const scoped = instances.filter(item => item.workspaceId === workspaceId && item.environmentId === environmentId);
      const accounts = await Promise.all(scoped.map(item => readAccount(client, item)));
      if (active) setResult({ saved, providerRevision, accounts });
    }).catch(() => {
      if (active) setResult({ saved, providerRevision, accounts: [], error: "Could not load local agents. Refresh to retry." });
    });
    return () => { active = false; };
  }, [client, saved, providerRevision]);

  const current = result?.saved === saved && result.providerRevision === providerRevision ? result : undefined;
  return useMemo(() => pickerCatalog(current, saved), [current, saved]);
}

function pickerCatalog(
  current: { accounts: Account[]; error?: string } | undefined,
  saved: HarnessSelectionResponse | null,
) {
  const accounts = current?.accounts ?? [];
  const selected = saved?.selection;
  const account = accounts.find(({ instance }) =>
    instance.instanceId === selected?.instanceId && instance.harness === selected.harness);
  const reason = !selected ? undefined
    : !current ? "Checking the saved agent…"
    : current.error ?? account?.reason ?? (
      account?.instance.connectionId !== selected.connectionId ? "The saved account is no longer connected."
      : !account.choices.some(choice => selectionKey(choice.selection) === selectionKey(selected))
        ? "The saved model is no longer available for this account." : undefined);
  const harnesses: ModelPickerHarness[] = accounts.map(({ instance, label, choices, reason }) => ({
    id: accountKey(instance),
    label,
    icon: instance.harness,
    unavailableReason: reason ?? "",
    models: choices.map(({ selection, label }) => ({ id: selection.modelId, name: label, efforts: [] })),
  }));
  const harnessChoice = selected ? { harnessId: accountKey(selected), modelId: selected.modelId } : undefined;
  // Keep a disconnected selection visible without offering it as a live model.
  if (selected && harnessChoice && !harnesses.some(item => item.id === harnessChoice.harnessId)) {
    harnesses.push({
      id: harnessChoice.harnessId, label: harnessLabels[selected.harness], icon: selected.harness,
      unavailableReason: reason ?? "Saved account unavailable.",
    });
  }
  harnesses.sort((a, b) => pickerOrder.indexOf(a.icon) - pickerOrder.indexOf(b.icon));
  function resolveChoice(harnessId: string, modelId: string) {
    return accounts.find(({ instance }) => accountKey(instance) === harnessId)
      ?.choices.find(({ selection }) => selection.modelId === modelId)?.selection;
  }
  const choices = accounts.flatMap(account => account.choices.map(choice => ({
    ...choice, label: account.label + " · " + choice.label,
  })));
  return { harnesses, harnessChoice, resolveChoice, choices, reason, catalogError: current?.error, discovering: Boolean(saved && !current) };
}
