import { harnessLabels, updateDevicePreferences, useDevicePreferences } from "@legioncode/client-ui";
import { HarnessKindSchema, type HarnessKind } from "@repo/platform-protocol";
import { useEffect, useState } from "react";
import { TerminalModelSchema } from "../../shared/desktop-terminal";
import { useLocalProfiles } from "./localProviderProfiles";

export function DesktopLocalAgents({ project, onOpen }: {
  project?: string;
  onOpen: (kind: HarnessKind) => boolean;
}) {
  const [blocked, setBlocked] = useState(false);
  const [installed, setInstalled] = useState<readonly string[]>();
  const [revision, setRevision] = useState(0);
  const profiles = useLocalProfiles();
  const prefs = useDevicePreferences();
  const { preferredHarness } = prefs;
  useEffect(() => {
    let active = true;
    void window.desktop.listInstalledHarnesses().then(items => {
      if (active) setInstalled(items);
    }, () => { if (active) setInstalled(undefined); });
    return () => { active = false; };
  }, [revision, profiles.codex?.profile?.prefs.binary, profiles.opencode?.profile?.prefs.binary]);

  return (
    <section className="grid gap-2" aria-label="Local agents">
      <div className="flex items-center justify-between gap-2">
        <h3 className="break-words text-sm font-medium">Local agents{project ? " · " + project : ""}</h3>
        <button type="button" className="text-xs underline" onClick={() => setRevision(n => n + 1)}>Refresh</button>
      </div>
      <div className="desktop-sidebar-tools desktop-agent-tools">
        {HarnessKindSchema.options.slice().sort((a, b) => Number(b === preferredHarness) - Number(a === preferredHarness)).map(kind => {
          const profile = kind === "codex" || kind === "opencode" ? profiles[kind]?.profile?.prefs : undefined;
          const enabled = kind === "claude" || kind === "antigravity" ? prefs[`${kind}LocalEnabled`] : profile?.enabled ?? true;
          const missing = installed && !installed.includes(kind);
          return <button key={kind} type="button" disabled={!enabled || missing} onClick={() => setBlocked(!onOpen(kind))}>
            {profile?.label ?? harnessLabels[kind]}
            <small className="block text-xs text-zinc-400">{!enabled ? "Disabled" : missing ? "CLI missing" : installed ? "Installed" : "Open CLI"}</small>
          </button>;
        })}
      </div>
      <p className="text-xs text-zinc-400">Sign in and approve changes in the CLI. Installation alone does not confirm account access.</p>
      {project && <div className="grid gap-2">
        <LocalDefaults kind="claude" />
        <LocalDefaults kind="antigravity" />
      </div>}
      {blocked && <p role="alert">Could not open a terminal. Check project access and close an unused terminal.</p>}
    </section>
  );
}

function LocalDefaults({ kind }: { kind: "claude" | "antigravity" }) {
  const prefs = useDevicePreferences();
  const value = prefs[`${kind}LocalModel`];
  const [model, setModel] = useState(value);
  const valid = !model.trim() || TerminalModelSchema.safeParse({ modelId: model.trim() }).success;
  const label = harnessLabels[kind];
  return <details className="rounded-lg border ui-muted-divider p-3 text-sm">
    <summary className="cursor-pointer">{label} defaults</summary>
    <label className="my-3 flex items-center gap-2">
      <input type="checkbox" checked={prefs[`${kind}LocalEnabled`]}
        onChange={e => updateDevicePreferences({ [`${kind}LocalEnabled`]: e.target.checked })} />
      Show in local agent pickers
    </label>
    <div className="flex gap-2">
      <input aria-label={label + " default model"} value={model} maxLength={256} placeholder="CLI default"
        onChange={e => setModel(e.target.value)}
        className="min-w-0 flex-1 rounded-md border ui-muted-divider bg-transparent px-3 py-2" />
      <button type="button" className="px-2 underline disabled:opacity-50" disabled={!valid || value === model.trim()}
        onClick={() => updateDevicePreferences({ [`${kind}LocalModel`]: model.trim() })}>Save</button>
    </div>
    <p className="mt-2 text-xs text-zinc-400">{valid
      ? "Use a model ID supported by your CLI. Clear the field to use its default."
      : "Enter a model ID without spaces or command flags."}</p>
  </details>;
}
