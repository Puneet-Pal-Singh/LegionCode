import type { ComposerPreferences } from "../conversation/composerPreferences.js";
import { PreferenceControl, PreferenceGroupView } from "./PreferenceControls.js";
import { composerGroup } from "./settingsCatalog.js";

export type ComposerSettingsPreferences = ComposerPreferences;

export function ComposerSettingsSection({ preferences, onChange }: {
  preferences: ComposerSettingsPreferences;
  onChange: (patch: Partial<ComposerSettingsPreferences>) => void;
}) {
  return <PreferenceGroupView title={composerGroup.title}>
    {composerGroup.rows.map((field) => (
      <PreferenceControl key={field.id} field={field}
        value={preferences[field.id]}
        onChange={(value) => onChange({ [field.id]: value })} />
    ))}
  </PreferenceGroupView>;
}
