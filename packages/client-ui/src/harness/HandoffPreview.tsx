import { useMemo, useState } from "react";
import { prepareAgentHandoff, type HandoffMessage, type HandoffMode } from "@legioncode/sdk";
import { readDevicePreferences } from "../settings/devicePreferences.js";
import { harnessControlClass } from "./HarnessConnectionSetup.js";

export function useHandoffPreview(
  history: readonly HandoffMessage[],
  prompt: string,
  destination: "local" | "cloud" = "local",
  initialMode?: HandoffMode,
) {
  const [settings] = useState(readDevicePreferences);
  const [mode, setMode] = useState<HandoffMode>(initialMode ?? (destination === "cloud" && settings.cloudDraftHistory !== "inherit"
    ? settings.cloudDraftHistory : settings.handoffHistory));
  const prepared = useMemo(() => prepareAgentHandoff(history, prompt, {
    mode, bytes: Number(settings.handoffBudget), activity: settings.handoffActivity,
  }), [history, prompt, mode, settings]);
  return { prepared, mode, setMode };
}

// The same draft and preview can also be embedded in Settings.
export function handoffStyles(dialog: boolean) {
  return {
    control: dialog ? "lc-dialog-control p-2" : harnessControlClass,
    button: dialog ? "lc-dialog-button px-3 py-1.5" : harnessControlClass,
    primary: dialog ? "lc-dialog-primary px-3 py-1.5" : harnessControlClass,
    muted: dialog ? "lc-dialog-muted" : "text-zinc-400",
    inset: dialog ? "lc-dialog-inset" : "rounded-md border ui-muted-divider",
  };
}

export function HandoffPreview({ prepared, mode, setMode, disabled, dialog = false }: ReturnType<typeof useHandoffPreview> & { disabled?: boolean; dialog?: boolean }) {
  if (!prepared.included && !prepared.omitted) return null;
  const styles = handoffStyles(dialog);
  return <div className={styles.inset + " grid min-w-0 grid-cols-1 gap-2 p-3"}>
    <label className="flex flex-wrap items-center justify-between gap-2">
      Conversation handoff
      <select disabled={disabled} value={mode} className={styles.control + " min-w-0 max-w-full"} onChange={event => {
        const next = event.target.value;
        if (next === "none" || next === "recent" || next === "history") setMode(next);
      }}>
        <option value="none">New request only</option>
        <option value="recent">Last four entries</option>
        <option value="history">First request and recent history</option>
      </select>
    </label>
    {prepared.included > 0 ? <details>
      <summary className={"cursor-pointer text-xs " + (dialog ? styles.muted : "text-zinc-300")}>
        Preview {prepared.included} {prepared.included === 1 ? "entry" : "entries"} · {prepared.bytes.toLocaleString()} bytes
        {prepared.shortened > 0 && " · " + prepared.shortened + " shortened"}
        {prepared.omitted > 0 && " · " + prepared.omitted + " omitted"}
      </summary>
      <pre className="mt-2 max-h-48 overflow-y-auto whitespace-pre-wrap break-words text-xs">{prepared.context}</pre>
    </details> : mode !== "none" && <p role="status">No room for history. Shorten your request to include it.</p>}
    <span className={"text-xs " + styles.muted}>Only loaded text is eligible. Attachments, commands and private reasoning stay out.</span>
  </div>;
}
