import { ProviderIcon, SettingsSwitch, harnessLabels, updateDevicePreferences, useDevicePreferences } from "@legioncode/client-ui";
import { HarnessKindSchema, type HarnessKind } from "@repo/platform-protocol";
import { useEffect, useState } from "react";
import { TerminalModelSchema } from "../../shared/desktop-terminal";
import { useLocalProfiles } from "./localProviderProfiles";

export function DesktopLocalAgents({ onOpen }: {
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
        <h3 className="break-words text-sm font-medium">Local agents</h3>
        <button type="button" className="text-xs underline" onClick={() => setRevision(n => n + 1)}>Refresh</button>
      </div>
      <div className="desktop-sidebar-tools desktop-agent-tools">
        {HarnessKindSchema.options.slice().sort((a, b) => Number(b === preferredHarness) - Number(a === preferredHarness)).map(kind => {
          const profile = kind === "codex" || kind === "opencode" ? profiles[kind]?.profile?.prefs : undefined;
          const enabled = kind === "claude" || kind === "antigravity" ? prefs[`${kind}LocalEnabled`] : profile?.enabled ?? true;
          const missing = installed && !installed.includes(kind);
          return <button key={kind} type="button" disabled={!enabled || missing} onClick={() => setBlocked(!onOpen(kind))}>
            <span className="flex items-center gap-1.5">
              <ProviderIcon providerId={kind} className="size-4!" />
              {profile?.label ?? harnessLabels[kind]}
            </span>
            <small className="block text-xs text-zinc-400">{!enabled ? "Disabled" : missing ? "CLI missing" : installed ? "Installed" : "Open CLI"}</small>
          </button>;
        })}
      </div>
      <p className="text-xs text-zinc-400">Sign in and approve changes in the CLI. Installation alone does not confirm account access.</p>
      {blocked && <p role="alert">Could not open a terminal. Check project access and close an unused terminal.</p>}
    </section>
  );
}

export function LocalAgentActions({ kind, project, installed, onOpen }: {
  kind: HarnessKind;
  project?: string;
  installed: boolean;
  onOpen?: () => boolean;
}) {
  const [blocked, setBlocked] = useState(false);
  const prefs = useDevicePreferences();
  const profiles = useLocalProfiles();
  const enabled = kind === "claude" || kind === "antigravity"
    ? prefs[`${kind}LocalEnabled`] : profiles[kind]?.profile?.prefs.enabled ?? true;
  return <>
    {onOpen && installed && <div className="lc-agent-method">
      <div><h3>Terminal</h3><p>Open {harnessLabels[kind]} in {project} to sign in and approve changes.</p></div>
      <button type="button" className="lc-key-action" disabled={!enabled}
        onClick={() => setBlocked(!onOpen())}>Open CLI</button>
    </div>}
    {blocked && <p role="alert">Could not open a terminal. Check project access and close an unused terminal.</p>}
    {(kind === "claude" || kind === "antigravity") && (
      <LocalDefaults key={kind + ":" + prefs[`${kind}LocalModel`]} kind={kind} />
    )}
  </>;
}

function LocalDefaults({ kind }: { kind: "claude" | "antigravity" }) {
  const prefs = useDevicePreferences();
  const value = prefs[`${kind}LocalModel`];
  const [model, setModel] = useState(value);
  const valid = !model.trim() || TerminalModelSchema.safeParse({ modelId: model.trim() }).success;
  const label = harnessLabels[kind];
  return <>
    <div className="lc-agent-method">
      <h3>Show in composer</h3>
      <SettingsSwitch label={`Enable ${label}`} checked={prefs[`${kind}LocalEnabled`]}
        onCheckedChange={enabled => updateDevicePreferences({ [`${kind}LocalEnabled`]: enabled })} />
    </div>
    <div className="lc-agent-method">
      <div><h3>Default model</h3>
        <p>{valid ? "Use a model ID supported by the CLI. Clear to use its default."
          : "Enter a model ID without spaces or command flags."}</p>
      </div>
      <form onSubmit={event => {
        event.preventDefault();
        if (valid) updateDevicePreferences({ [`${kind}LocalModel`]: model.trim() });
      }}>
        <input aria-label={label + " default model"} value={model} maxLength={256} placeholder="CLI default"
          aria-invalid={!valid} onChange={e => setModel(e.target.value)}
          className="rounded-md border ui-muted-divider bg-transparent px-3 py-2" />
        <button className="lc-key-action" disabled={!valid || value === model.trim()}>Save</button>
      </form>
    </div>
  </>;
}
