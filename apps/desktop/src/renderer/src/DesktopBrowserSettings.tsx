import { ArrowLeft } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { browserViewportPresets, type BrowserViewportPreset } from "./DesktopBrowserDevice";
import {
  browserSearchProviders,
  defaultBrowserPreferences,
  readBrowserPreferences,
  subscribeBrowserPreferences,
  writeBrowserPreferences,
  type BrowserPreferences,
} from "./browserPreferences";

const zoomLevels = [50, 60, 70, 80, 90, 100, 110, 120, 125, 130, 140, 150, 160, 170, 180, 190, 200];

export function DesktopBrowserSettings({ onBack }: { onBack?: () => void }) {
  const [preferences, setPreferences] = useState(readBrowserPreferences);
  const [saveError, setSaveError] = useState(false);
  const titleId = useId();
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    back.current?.focus();
    return subscribeBrowserPreferences(() => {
      setPreferences(readBrowserPreferences());
      setSaveError(false);
    });
  }, []);

  const save = (next: BrowserPreferences) => {
    try {
      writeBrowserPreferences(next);
    } catch {
      setSaveError(true);
    }
  };

  return (
    <section className="desktop-browser-settings" aria-labelledby={titleId}>
      <header>
        {onBack && <button ref={back} type="button" className="desktop-sidebar-tab-action" aria-label="Back to browser options" onClick={onBack}>
          <ArrowLeft size={14} />
        </button>}
        <h2 id={titleId}>Browser settings</h2>
      </header>
      <label>
        Search provider
        <select value={preferences.search}
          onChange={(event) => save({ ...preferences, search: event.target.value as BrowserPreferences["search"] })}>
          {Object.entries(browserSearchProviders).map(([id, provider]) => (
            <option key={id} value={id}>{provider.label}</option>
          ))}
        </select>
      </label>
      <label>
        Default viewport
        <select value={preferences.viewport}
          onChange={(event) => save({ ...preferences, viewport: event.target.value as BrowserViewportPreset })}>
          {browserViewportPresets.map((preset) => <option key={preset}>{preset}</option>)}
        </select>
      </label>
      <label>
        Default page zoom
        <select value={preferences.zoom} onChange={(event) => save({ ...preferences, zoom: Number(event.target.value) })}>
          {zoomLevels.map((percent) => <option key={percent} value={percent}>{percent}%</option>)}
        </select>
      </label>
      <p>Viewport and zoom defaults apply to new Browser tabs.</p>
      {saveError ? <p role="alert">Couldn’t save browser settings.</p> : null}
      <button type="button" onClick={() => save(defaultBrowserPreferences)}>Restore browser defaults</button>
    </section>
  );
}
