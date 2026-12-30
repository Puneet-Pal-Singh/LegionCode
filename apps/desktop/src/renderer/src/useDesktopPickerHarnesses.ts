import type { OpenLocalAgent } from "./DesktopRightPanel";
import { TerminalModelSchema } from "../../shared/desktop-terminal";
import { preferredModels } from "../../shared/local-provider-profile";
import { changeProfile, refreshProfile, useLocalProfiles } from "./localProviderProfiles";
import { useDevicePreferences, harnessCatalog, type ModelPickerHarness } from "@legioncode/client-ui";
import { HarnessKindSchema } from "@repo/platform-protocol";
import { useEffect, useMemo, useState } from "react";

const emptyHarnesses: readonly ModelPickerHarness[] = [];

/** Only installed CLIs can be explicit terminal handoff targets. */
export function useDesktopPickerHarnesses(
  active: boolean,
  revision: number,
  launch: OpenLocalAgent,
): readonly ModelPickerHarness[] {
  const profiles = useLocalProfiles();
  const preferences = useDevicePreferences();
  const request = useMemo(() => active ? { revision } : null, [active, revision]);
  const [read, setRead] = useState<{
    request: NonNullable<typeof request>;
    items: readonly ModelPickerHarness[];
  } | null>(null);

  useEffect(() => {
    if (!request) return;
    let current = true;
    void window.desktop.listInstalledHarnesses().then(installed => {
      if (!current) return;
      const installedKinds = new Set(installed);
      const items = harnessCatalog.flatMap(({ kind, label, icon }): ModelPickerHarness[] => {
        if (!installedKinds.has(kind)) return [];
        const terminal = HarnessKindSchema.safeParse(kind);
        return [{
          id: kind,
          openTerminal: terminal.success ? (choice, draft, append) => {
            if (!choice) return launch(terminal.data, undefined, draft, append);
            if (choice.harnessId !== kind || (kind !== "codex" && choice.effort)) return false;
            const model = TerminalModelSchema.safeParse({ modelId: choice.modelId, effort: choice.effort });
            if (!model.success || (kind === "opencode" && (!choice.modelId.includes("/") || choice.effort))) return false;
            return launch(terminal.data, model.data, draft, append);
          } : undefined,
          label,
          icon,
          unavailableReason: "CLI installed. Open Coding agents to check account and runtime setup.",
        }];
      });
      setRead({ request, items });
      for (const { id } of items) if (id === "codex" || id === "opencode") void refreshProfile(id);
    }, () => {
      if (current) setRead({ request, items: [] });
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
