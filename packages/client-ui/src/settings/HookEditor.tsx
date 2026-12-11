import { useState } from "react";
import {
  HOOK_OBSERVERS, matchesTool, observerKey, observerTool, observerToolPattern,
  type HookDefinition,
} from "@legioncode/sdk";

export const hookButton = "inline-flex min-h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-zinc-700 px-2.5 text-xs font-medium transition hover:bg-white/5 disabled:opacity-50";
const field = "mt-1 block min-h-9 w-full rounded-lg border border-zinc-700 bg-zinc-950/40 px-2.5 text-sm text-zinc-100";
const events = Object.keys(HOOK_OBSERVERS) as HookDefinition["eventName"][];

export function HookEditor({ current, initialEvent, busy, cancel, save }: {
  initialEvent?: HookDefinition["eventName"];
  current?: HookDefinition;
  busy: boolean;
  cancel(): void;
  save(definition: HookDefinition): void;
}) {
  const [event, setEvent] = useState(current?.eventName ?? initialEvent ?? "PostToolUse");
  const [name, setName] = useState(current?.displayName ?? "");
  const [filter, setFilter] = useState(current ? observerTool(current) ?? "" : "");
  const tool = matchesTool(event) ? filter.trim() : "";
  const valid = !tool || observerToolPattern.test(tool);
  const observer = HOOK_OBSERVERS[event];
  return (
    <form className="space-y-4 rounded-xl border border-zinc-700 p-4 text-sm"
      onSubmit={e => {
        e.preventDefault();
        if (!valid || busy) return;
        save({
          handlerId: current?.handlerId ?? "user." + crypto.randomUUID(),
          source: "user", eventName: event, enabled: current?.enabled ?? true,
          timeoutMs: current?.timeoutMs ?? 3000, order: current?.order ?? 100,
          displayName: name.trim() || observer.label, configurationKey: observerKey(event, tool),
        });
      }}>
      <div className="flex flex-wrap gap-4">
        <label className="min-w-0 flex-[1_1_13rem]">Event
          <select className={field} value={event} disabled={busy}
            onChange={e => setEvent(e.currentTarget.value as HookDefinition["eventName"])}>
            {events.map(key => <option key={key} value={key}>{HOOK_OBSERVERS[key].label}</option>)}
          </select>
        </label>
        <label className="min-w-0 flex-[1_1_13rem]">Name
          <input className={field} value={name} disabled={busy} maxLength={120}
            onChange={e => setName(e.currentTarget.value)} placeholder={observer.label} />
        </label>
      </div>
      {matchesTool(event) && <label className="block">Exact tool name <span className="text-zinc-400">(optional)</span>
        <input className={field + " font-mono"} placeholder="All tools" spellCheck={false}
          disabled={busy} value={filter} onChange={e => setFilter(e.currentTarget.value)}
          maxLength={160} aria-invalid={!valid} aria-describedby="hook-filter-help" />
        <span id="hook-filter-help" className={"mt-1 block text-xs " + (valid ? "text-zinc-400" : "text-red-300")}>
          {valid ? "Use a tool ID such as read_file. Leave blank to match every tool." :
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
          {busy ? "Saving…" : current ? "Save changes" : "Create hook"}
        </button>
      </div>
    </form>
  );
}
