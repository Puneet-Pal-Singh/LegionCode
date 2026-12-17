import { Check, ChevronDown, Folder, ListTree } from "lucide-react";
import type { ReactNode } from "react";
import type { PreferenceField } from "./settingsCatalog.js";
import { SettingsSwitch } from "./Switch.js";

export function PreferenceGroupView({ title, children }: { title: string; children: ReactNode }) {
  return <section className="lc-preference-group">
    <h3>{title}</h3>
    <div className="lc-preference-rows">{children}</div>
  </section>;
}

export function PreferenceControl({ field, value, onChange, hint, disabled }: {
  field: PreferenceField;
  value: string | boolean;
  onChange: (value: string | boolean) => void;
  hint?: string;
  disabled?: boolean;
}) {
  const { id, label, description, options } = field;
  const segmented = id === "sidebarView" || id === "theme" || id === "followUpBehavior";
  const descriptionId = "lc-hint-" + id;
  return (
    <div className="lc-preference-row" data-setting={id}>
      <div className="lc-preference-copy">
        <span>{label}</span>
        <p id={descriptionId}>{hint ?? description}</p>
      </div>
      {typeof value === "boolean" ? (
        <SettingsSwitch label={label} descriptionId={descriptionId} checked={value} disabled={disabled} onCheckedChange={onChange} />
      ) : segmented ? (
        <div className="lc-segmented" role="group" aria-label={label} aria-describedby={descriptionId}>
          {Object.entries(options ?? {}).map(([key, text]) => (
            <button key={key} type="button" aria-pressed={value === key} onClick={() => onChange(key)}>
              {id === "sidebarView" && (key === "projects" ? <Folder size={14} /> : <ListTree size={14} />)}
              {id === "theme" && <span className="lc-swatch" data-palette={key}>{value === key && <Check size={12} />}</span>}
              {text}
            </button>
          ))}
        </div>
      ) : (
        <div className="lc-preference-select">
          <select value={value} aria-label={label} aria-describedby={descriptionId}
            onChange={(event) => onChange(event.currentTarget.value)}>
            {Object.entries(options ?? {}).sort(([a], [b]) => a === "default" ? -1 : b === "default" ? 1 : 0)
              .map(([key, text]) => <option key={key} value={key}>{text}</option>)}
          </select>
          <ChevronDown size={14} aria-hidden />
        </div>
      )}
    </div>
  );
}
