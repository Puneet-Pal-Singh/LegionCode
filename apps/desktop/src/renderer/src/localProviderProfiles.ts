import { useEffect, useSyncExternalStore } from "react";
import type {
  CatalogKind,
  ProfileCommand,
  ProfileSnapshot,
} from "../../shared/local-provider-profile";

type Catalog = Awaited<ReturnType<typeof window.desktop.localProviderCatalog>>;
type Entry = {
  profile?: ProfileSnapshot;
  catalog?: Catalog;
  checkedAt?: number;
  loading?: boolean;
  error?: string;
};
let entries: Partial<Record<CatalogKind, Entry>> = {};
const listeners = new Set<() => void>();
const pending = new Map<CatalogKind, Promise<void>>();
const generations = { codex: 0, opencode: 0, claude: 0, antigravity: 0 };
function update(kind: CatalogKind, changes: Partial<Entry>) {
  entries = { ...entries, [kind]: { ...entries[kind], ...changes } };
  listeners.forEach((notify) => notify());
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
export function useLocalProfiles() {
  return useSyncExternalStore(subscribe, () => entries);
}

export function refreshProfile(
  kind: CatalogKind,
  force = false,
): Promise<void> {
  if (!force && pending.has(kind)) return pending.get(kind)!;
  const current = entries[kind];
  if (
    !force &&
    current?.checkedAt &&
    Date.now() - current.checkedAt < 30_000 &&
    !current.catalog?.error
  )
    return Promise.resolve();
  const generation = ++generations[kind];
  update(kind, { loading: true, error: undefined });
  const read = Promise.all([
    window.desktop.localProviderProfile(kind, { action: "read" }),
    window.desktop.localProviderCatalog(kind),
  ])
    .then(([profile, catalog]) => {
      if (generation === generations[kind])
        update(kind, {
          profile,
          catalog,
          checkedAt: Date.now(),
          loading: false,
        });
    })
    .catch(() => {
      if (generation === generations[kind])
        update(kind, {
          loading: false,
          catalog: undefined,
          checkedAt: undefined,
          error: "Could not read local provider settings.",
        });
    })
    .finally(() => {
      if (pending.get(kind) === read) pending.delete(kind);
    });
  pending.set(kind, read);
  return read;
}

export function useLocalProfile(kind: CatalogKind) {
  const state = useLocalProfiles()[kind];
  useEffect(() => {
    void refreshProfile(kind);
  }, [kind]);
  return state;
}
export async function changeProfile(
  kind: CatalogKind,
  command: ProfileCommand,
) {
  const profile = await window.desktop.localProviderProfile(kind, command);
  if (command.action.startsWith("reveal")) {
    // A Finder action only rechecks the file. Keep any catalog read in flight.
    const current = entries[kind]?.profile;
    if (current && current.config?.path === profile.config?.path)
      update(kind, { profile: { ...current, config: profile.config } });
    return;
  }
  ++generations[kind];
  update(kind, { profile, loading: false });
  if (
    !entries[kind]?.catalog ||
    command.action !== "update" ||
    ["binary", "home", "shadow", "serverUrl", "usageAccess", "args"].some(
      (key) => Object.prototype.hasOwnProperty.call(command.changes, key),
    )
  )
    await refreshProfile(kind, true);
}
