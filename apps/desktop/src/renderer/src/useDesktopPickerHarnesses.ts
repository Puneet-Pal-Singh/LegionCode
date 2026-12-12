import type { OpenLocalAgent } from "./DesktopRightPanel";
import { TerminalModelSchema } from "../../shared/desktop-terminal";
import { preferredModels } from "../../shared/local-provider-profile";
import { changeProfile, refreshProfile, useLocalProfiles } from "./localProviderProfiles";
import { useDevicePreferences, harnessCatalog, type ModelPickerHarness } from "@legioncode/client-ui";
import type { AppServerClient } from "@legioncode/sdk";
import { HarnessKindSchema, type HarnessStatusRequest } from "@repo/platform-protocol";
import { useEffect, useMemo, useState } from "react";
import type { InstalledDesktopHarness } from "../../shared/desktop-api";

const emptyHarnesses: readonly ModelPickerHarness[] = [];

/** Installed CLI names are local to this computer. Saved connections are scoped to one grant. */
export function useDesktopPickerHarnesses(
  scope: (HarnessStatusRequest & { client: AppServerClient; grantedAt: string }) | null,
  active: boolean,
  revision: number,
  launch: OpenLocalAgent,
): readonly ModelPickerHarness[] {
  const profiles = useLocalProfiles();
  const preferences = useDevicePreferences();
  const request = useMemo(() => active ? { scope, revision } : null, [active, revision, scope]);
  const [read, setRead] = useState<{
    request: NonNullable<typeof request>;
    items: readonly ModelPickerHarness[];
  } | null>(null);

  useEffect(() => {
    if (!request) return;
    let current = true;
    const owner = request.scope;
    const loadSaved = async () => {
      if (!owner) return [];
      const { workspaceId, environmentId } = owner;
      const { instances } = await owner.client.getHarnessStatus({ workspaceId, environmentId });
      if (instances.some((item) => item.workspaceId !== workspaceId || item.environmentId !== environmentId)) {
        throw new Error("Harness status belongs to a different workspace.");
      }
      return instances.filter((item) => item.connectionId !== null).map((item) => item.harness);
    };
    void Promise.allSettled([
      window.desktop.listInstalledHarnesses(),
      loadSaved(),
    ]).then(([installed, saved]) => {
      if (!current) return;
      const installedKinds = new Set(installed.status === "fulfilled" ? installed.value : []);
      const savedKinds = new Set<InstalledDesktopHarness>(saved.status === "fulfilled" ? saved.value : []);
      const items = harnessCatalog.flatMap(({ kind, label, icon }): ModelPickerHarness[] => {
        const configured = savedKinds.has(kind);
        if (!configured && !installedKinds.has(kind)) return [];
        const terminal = HarnessKindSchema.safeParse(kind);
        return [{
          id: kind,
          openTerminal: terminal.success && installedKinds.has(kind) ? (choice, draft, append) => {
            if (!choice) return launch(terminal.data, undefined, draft, append);
            if (choice.harnessId !== kind || (kind !== "codex" && choice.effort)) return false;
            const model = TerminalModelSchema.safeParse({ modelId: choice.modelId, effort: choice.effort });
            if (!model.success || (kind === "opencode" && (!choice.modelId.includes("/") || choice.effort))) return false;
            return launch(terminal.data, model.data, draft, append);
          } : undefined,
          label,
          icon,
          unavailableReason: configured
            ? "Connection saved. Open the CLI to run a local session."
            : "CLI installed. Open Coding agents to check account and runtime setup.",
        }];
      });
      setRead({ request, items });
      for (const { id } of items) if (id === "codex" || id === "opencode") void refreshProfile(id);
    });
    return () => { current = false; };
  }, [request, launch]);

  return useMemo(() => read?.request === request ? read.items.flatMap(item => {
    if ((item.id === "codex" || item.id === "opencode" || item.id === "claude" || item.id === "antigravity") &&
        profiles[item.id]?.profile?.invalidLinks) {
      return [{ ...item, openTerminal: undefined, models: [],
        unavailableReason: "Reconnect the saved key in Coding agents." }];
    }
    if (item.id === "claude" || item.id === "antigravity") {
      if (!preferences[`${item.id}LocalEnabled`]) return [];
      const id = preferences[`${item.id}LocalModel`];
      return [{ ...item, models: id ? [{ id, name: id, efforts: [] }] : [],
        unavailableReason: item.openTerminal ? "Use the CLI default or set a model in Coding agents." : item.unavailableReason }];
    }
    if (item.id !== "codex" && item.id !== "opencode") return [item];
    const kind = item.id;
    const entry = profiles[kind];
    const prefs = entry?.profile?.prefs;
    if (prefs && !prefs.enabled) return [];
    const hidden = new Set(prefs?.hidden);
    return [{
      ...item, label: prefs?.label ?? item.label,
      favorites: prefs?.favorites,
      toggleFavorite: prefs ? (id: string) => {
        const favorites = new Set(prefs.favorites);
        if (!favorites.delete(id)) favorites.add(id);
        return changeProfile(kind, { action: "update", changes: { favorites: [...favorites] } });
      } : undefined,
      models: prefs ? preferredModels(entry?.catalog?.models ?? [], prefs)
        .filter(model => !hidden.has(model.id))
        // OpenCode mini accepts a provider/model but has no variant flag.
        .map(model => item.id === "opencode" ? { ...model, efforts: [] } : model) : [],
      unavailableReason: entry?.error ?? entry?.catalog?.error ?? (entry?.loading || !entry
        ? "Reading CLI models…" : "No enabled models. Open Coding agents to manage this catalog."),
    }];
  }) : emptyHarnesses, [read, request, profiles, preferences]);
}
