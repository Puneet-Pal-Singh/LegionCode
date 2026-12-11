import { useId, useState } from "react";
import type { HookRow } from "./HookRows.js";
import {
  HOOK_OBSERVERS, matchesTool, observerKey, observerTool, observerToolPattern,
  type HookDefinition,
} from "@legioncode/sdk";

export const hookButton = "inline-flex min-h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-zinc-700 px-2.5 text-xs font-medium transition hover:bg-white/5 disabled:opacity-50";
const field = "mt-1 block min-h-9 w-full rounded-lg border border-zinc-700 bg-zinc-950/40 px-2.5 text-sm text-zinc-100";
const events = Object.keys(HOOK_OBSERVERS) as HookDefinition["eventName"][];

export function HookEditor({ current, initialEvent, busy, cancel, save, canChooseCommand }: {
  initialEvent?: HookDefinition["eventName"];
  current?: HookRow;
  canChooseCommand?: boolean;
  busy: boolean;
  cancel(): void;
  save(definition: HookDefinition, chooseCommand: boolean): void;
}) {
  const toolHint = useId();
  const [event, setEvent] = useState(current?.eventName ?? initialEvent ?? "PostToolUse");
  const [name, setName] = useState(current?.displayName ?? "");
  const [filter, setFilter] = useState(current ? observerTool(current) ?? "" : "");
  const [command, setCommand] = useState(!!current?.command);
  const [timeout, setTimeoutSeconds] = useState(String((current?.timeoutMs ?? 3000) / 1000));
  const tool = matchesTool(event) ? filter.trim() : "";
  const validTool = !tool || observerToolPattern.test(tool);
  const timeoutMs = Math.round(Number(timeout) * 1000);
  const valid = validTool && timeoutMs >= 50 && timeoutMs <= 30000;
  const observer = HOOK_OBSERVERS[event];
  return (
    <form className="space-y-4 rounded-xl border border-zinc-700 p-4 text-sm"
      onSubmit={e => {
        e.preventDefault();
        if (!valid || busy) return;
        save({
          handlerId: current?.handlerId ?? "user." + crypto.randomUUID(),
          source: "user", eventName: event, enabled: current?.enabled ?? true,
          timeoutMs, order: current?.order ?? 100,
          displayName: name.trim() || observer.label, configurationKey: observerKey(event, tool),
        }, command);
      }}>
      <div className="flex flex-wrap gap-4">
        <label className="min-w-0 flex-[1_1_13rem]">Event
          <select aria-label="Event" className={field} value={event} disabled={busy}
            onChange={e => setEvent(e.currentTarget.value as HookDefinition["eventName"])}>
            {events.map(key => <option key={key} value={key}>{HOOK_OBSERVERS[key].label}</option>)}
          </select>
        </label>
        <label className="min-w-0 flex-[1_1_13rem]">Name
          <input aria-label="Name" className={field} value={name} disabled={busy} maxLength={120}
            onChange={e => setName(e.currentTarget.value)} placeholder={observer.label} />
        </label>
      </div>
      <div className="flex flex-wrap gap-4">
        {canChooseCommand && <label className="min-w-0 flex-[1_1_13rem]">Action
          <select aria-label="Action" className={field} value={command ? "command" : "observe"} disabled={busy || !!current}
            onChange={e => setCommand(e.currentTarget.value === "command")}>
            <option value="observe">Record activity</option>
            <option value="command">Run a local command</option>
          </select>
        </label>}
        <label className="min-w-0 flex-[1_1_10rem]">Timeout in seconds
          <input aria-label="Timeout in seconds" type="number" required min={0.05} max={30} step={0.001} className={field}
            value={timeout} disabled={busy} onChange={e => setTimeoutSeconds(e.currentTarget.value)} />
        </label>
      </div>
      {command && <p className="text-xs leading-5 text-zinc-400">
        Choose an executable outside the project. It runs as you and receives event metadata as JSON
        on standard input. LegionCode omits prompts and tool output. Changes to the executable require a new review.
      </p>}
      {matchesTool(event) && <label className="block">Exact tool name <span className="text-zinc-400">(optional)</span>
        <input aria-label="Exact tool name" className={field + " font-mono"} placeholder="All tools" spellCheck={false}
          disabled={busy} value={filter} onChange={e => setFilter(e.currentTarget.value)}
          maxLength={160} aria-invalid={!validTool} aria-describedby={toolHint} />
        <span id={toolHint} className={"mt-1 block text-xs " + (validTool ? "text-zinc-400" : "text-red-300")}>
          {validTool ? "Use a tool ID such as read_file. Leave blank to match every tool." :
            "Enter one tool ID without spaces or wildcards."}
        </span>
      </label>}
      <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400">
        <code className="rounded bg-zinc-800 px-1.5 py-1 text-zinc-200">{event}</code>
        <span>{observer.description}</span>
      </div>
      <div className="flex justify-end gap-2">
        <button type="button" className={hookButton} disabled={busy} onClick={cancel}>Cancel</button>
        <button type="submit" disabled={!valid || busy} className={hookButton + " bg-zinc-100 text-zinc-950 hover:!bg-zinc-300"}>
          {busy ? "Saving…" : command ? "Choose command…" : current ? "Save changes" : "Create hook"}
        </button>
      </div>
    </form>
  );
}
