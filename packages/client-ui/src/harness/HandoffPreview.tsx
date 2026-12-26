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

export function HandoffPreview({ prepared, mode, setMode, disabled }: ReturnType<typeof useHandoffPreview> & { disabled?: boolean }) {
  if (!prepared.included && !prepared.omitted) return null;
  return <div className="grid min-w-0 grid-cols-1 gap-2 rounded-md border ui-muted-divider p-3">
    <label className="flex flex-wrap items-center justify-between gap-2">
      Conversation handoff
      <select disabled={disabled} value={mode} className={harnessControlClass + " min-w-0 max-w-full"} onChange={event => {
        const next = event.target.value;
        if (next === "none" || next === "recent" || next === "history") setMode(next);
      }}>
        <option value="none">New request only</option>
        <option value="recent">Last four entries</option>
        <option value="history">First request and recent history</option>
      </select>
    </label>
    {prepared.included > 0 ? <details>
      <summary className="cursor-pointer text-xs text-zinc-300">
        Preview {prepared.included} {prepared.included === 1 ? "entry" : "entries"} · {prepared.bytes.toLocaleString()} bytes
        {prepared.shortened > 0 && " · " + prepared.shortened + " shortened"}
        {prepared.omitted > 0 && " · " + prepared.omitted + " omitted"}
      </summary>
      <pre className="mt-2 max-h-48 overflow-y-auto whitespace-pre-wrap break-words text-xs">{prepared.context}</pre>
    </details> : mode !== "none" && <p role="status">No room for history. Shorten your request to include it.</p>}
    <span className="text-xs text-zinc-400">Only loaded text is eligible. Attachments, commands and private reasoning stay out.</span>
  </div>;
}
