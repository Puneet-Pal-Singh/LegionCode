import { useEffect, useState, type ReactNode } from "react";
import { setSidebarView, useSidebarView } from "../navigation/sidebarViewPreference.js";
import { followUpShortcuts } from "../conversation/conversation/composer-keyboard.js";
import { useComposerPreferences } from "../conversation/composerPreferences.js";
import { updateDevicePreferences, useDevicePreferences } from "./devicePreferences.js";
import { PreferenceControl, PreferenceGroupView } from "./PreferenceControls.js";
import { availablePreference, groups, composerGroup, type SettingsSection } from "./settingsCatalog.js";

export function Preferences({ section, desktop = false, composer }: {
  section: SettingsSection;
  desktop?: boolean;
  composer?: ReactNode;
}) {
  const settings = useDevicePreferences();
  const sidebarView = useSidebarView();
  const [requesting, setRequesting] = useState(false);
  const [failure, setFailure] = useState<string>();
  const supported = typeof Notification !== "undefined";
  const granted = supported && Notification.permission === "granted";

  useEffect(() => {
    function unavailable() {
      setFailure("System alerts aren’t available here. Try in-app notifications.");
    }
    window.addEventListener("legioncode:notification-unavailable", unavailable);
    return () => window.removeEventListener("legioncode:notification-unavailable", unavailable);
  }, []);

  async function toggleSystemAlerts(enabled: boolean) {
    setFailure(undefined);
    if (!enabled || granted) {
      updateDevicePreferences({ systemAlerts: enabled });
      return;
    }
    setRequesting(true);
    try {
      const allowed = await Notification.requestPermission() === "granted";
      updateDevicePreferences({ systemAlerts: allowed });
      if (!allowed) setFailure("Allow notifications in your browser or system settings, then try again.");
    } catch {
      setFailure("Couldn’t request permission. Check notification settings on this device.");
    } finally {
      setRequesting(false);
    }
  }

  return <>
    {groups.filter((group) => group.section === section).map((group) => {
      if (group === composerGroup) return <div key={group.title}>{composer}</div>;
      const rows = group.rows.filter((field) => availablePreference(field, desktop));
      if (!rows.length) return null;
      return <PreferenceGroupView key={group.title} title={group.title}>
        {rows.map((field) => {
          const { id } = field;
          if (id === "cloudProjectFiles" && !settings.cloudFilePicker) return null;
          if (id === "sidebarView") return <PreferenceControl key={id} field={field} value={sidebarView}
            onChange={(value) => setSidebarView(value === "activity" ? "activity" : "projects")} />;
          if (id === "systemAlerts") return <PreferenceControl key={id} field={field}
            disabled={!supported || requesting} value={settings.systemAlerts && granted}
            hint={!supported ? "System notifications are unavailable on this device."
              : failure ?? (Notification.permission === "denied" ? "Notifications are blocked. Enable them in your browser or system settings." : undefined)}
            onChange={(value) => void toggleSystemAlerts(Boolean(value))} />;
          if (!(id in settings)) return null;
          return <PreferenceControl key={id} field={field} value={settings[id as keyof typeof settings & typeof id]}
            onChange={(value) => updateDevicePreferences({ [id]: value })} />;
        })}
        {section === "terminal" && (
          <div className="lc-code-sample" aria-label="Terminal preview">
            <code className="lc-terminal-sample" style={{ fontSize: Number(settings.terminalSize) }}>
              <em>~/project</em> $ git status
              <span data-shape={settings.cursorStyle} data-blink={settings.cursorBlink && !settings.reduceMotion} />
            </code>
          </div>
        )}
        {section === "files" && group.title === "Code review" && <DiffPreview />}
        {section === "appearance" && group.title === "Typography" &&
          <div className="lc-code-sample"><code><b>const</b> workspace = <em>"LegionCode"</em></code></div>}
      </PreferenceGroupView>;
    })}
  </>;
}

function DiffPreview() {
  const { diffLayout, diffWrap } = useDevicePreferences();
  return <div aria-label="Diff preview" className="lc-code-sample">
    <div className="lc-diff-sample" data-split={diffLayout === "split"} data-wrap={diffWrap}>
      <code data-lc-diff="deleted">− const limit = 5</code>
      <code data-lc-diff="added">+ const limit = 10</code>
    </div>
  </div>;
}

export function Shortcuts({ openChat, skills }: { openChat: () => void; skills: boolean }) {
  const preferences = useComposerPreferences();
  const { sendShortcut } = preferences;
  const { queue, steer } = followUpShortcuts(preferences);
  const modifier = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";
  const rows = [
    ["Send a message", sendShortcut === "enter" ? ["Enter"] : [modifier, "Enter"]],
    ["Add a new line", ["Shift", "Enter"]],
    ...(skills ? [
      ["Browse commands at the start of a line", ["/"]],
      ["Choose a skill in chat", ["$"]],
      ["Choose a skill by slash command", ["/skill:"]],
      ["Select MCP tools", ["/mcp"]],
      ["Preview MCP prompts", ["/prompts"]],
      ["Choose tools from an open page", ["/webmcp"]],
    ] as const : []),
    ["Queue while running", queue],
    ["Steer while running", steer],
    ["Search settings", ["/"]],
    ["Clear search or close settings", ["Esc"]],
  ] as const;
  return <PreferenceGroupView title="Keyboard shortcuts">
    {rows.map(([label, keys]) => <div className="lc-preference-row" key={label}>
      <span>{label}</span>
      <span className="lc-shortcut">{keys.map((key) => <kbd key={key}>{key}</kbd>)}</span>
    </div>)}
    <div className="lc-preference-row"><button className="lc-text-action" type="button" onClick={openChat}>Change send shortcut</button></div>
  </PreferenceGroupView>;
}

export function SettingsGeneralPanel({ composerSettings, scopeDescription, desktop }: {
  desktop?: boolean;
  composerSettings?: ReactNode;
  scopeDescription?: string;
}) {
  return <>
    <Preferences section="general" desktop={desktop} />
    {scopeDescription && <p className="lc-settings-note">{scopeDescription}</p>}
    {composerSettings}
  </>;
}
