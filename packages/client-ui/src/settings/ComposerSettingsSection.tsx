import { followUpShortcuts } from "../conversation/conversation/composer-keyboard.js";
import type { ComposerPreferences } from "../conversation/composerPreferences.js";
import { PreferenceControl, PreferenceGroupView } from "./PreferenceControls.js";
import { composerGroup } from "./settingsCatalog.js";

export type ComposerSettingsPreferences = ComposerPreferences;

export function ComposerSettingsSection({ preferences, onChange }: {
  preferences: ComposerSettingsPreferences;
  onChange: (patch: Partial<ComposerSettingsPreferences>) => void;
}) {
  const { alternate } = followUpShortcuts(preferences);
  const shortcut = alternate[0] === "⌘"
    ? alternate.map((key) => key === "Shift" ? "⇧" : key === "Enter" ? "↩" : key).join("")
    : alternate.join("+");
  return <PreferenceGroupView title={composerGroup.title}>
    {composerGroup.rows.map((field) => (
      <PreferenceControl key={field.id} field={field}
        value={preferences[field.id]}
        hint={field.id === "followUpBehavior"
          ? `Queue follow-ups while LegionCode runs or steer the current run. Press ${shortcut} to do the opposite for one message.`
          : undefined}
        onChange={(value) => onChange({ [field.id]: value })} />
    ))}
  </PreferenceGroupView>;
}
