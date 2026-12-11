import { useState } from "react";
import { Activity, ChevronRight, Pencil, SquareTerminal, Trash2 } from "lucide-react";
import {
  HOOK_OBSERVERS, observerTool, type HookDefinition, type HookSettingsAuditReadModel,
} from "@legioncode/sdk";
import { SettingsSwitch } from "./Switch.js";
import { hookButton } from "./HookEditor.js";

export type HookRow = HookDefinition & { command?: { path: string } };

export function HookRows({ rows, locked, audits, edit, toggle, remove }: {
  rows: readonly HookRow[];
  locked: boolean;
  audits?: readonly HookSettingsAuditReadModel[];
  edit(row: HookRow): void;
  toggle(row: HookRow): void;
  remove(row: HookRow): void;
}) {
  const [pending, setPending] = useState<string>();
  const ordered = [...rows].sort((a, b) => a.order - b.order || a.handlerId.localeCompare(b.handlerId));
  const events = (Object.keys(HOOK_OBSERVERS) as HookDefinition["eventName"][])
    .filter(event => ordered.some(row => row.eventName === event));
  return <div className="lc-hook-groups">
    {events.map(event => <section key={event}>
      <header><strong>{event}</strong><small>{HOOK_OBSERVERS[event].description}</small></header>
      {ordered.filter(row => row.eventName === event).map(row => {
        const id = row.handlerId;
        const tool = observerTool(row);
        const owned = row.source === "user";
        const audit = audits?.find(item => item.handlerId === id && item.source === row.source && item.eventName === event);
        return <div key={id} className="lc-hook-row ui-surface-section">
          <details>
            <summary>
              {row.command ? <SquareTerminal size={15} /> : <Activity size={15} />}
              <span>{row.displayName}</span>
              {tool && <code>{tool}</code>}
              <ChevronRight size={15} />
            </summary>
            <div className="lc-hook-properties">
              <dl>
                <dt>Hook type</dt><dd>{event}</dd>
                {!owned && <><dt>Managed by</dt><dd>{row.source}</dd></>}
                {row.command ? <><dt>Command</dt><dd><code>{row.command.path}</code></dd></>
                  : <><dt>Action</dt><dd>{tool === null ? "Handler unavailable" : "Record activity"}</dd></>}
                {tool && <><dt>Tool</dt><dd><code>{tool}</code></dd></>}
                <dt>Timeout</dt><dd>{row.timeoutMs / 1000}s</dd>
                {audit && <><dt>Last run</dt><dd className={audit.lastError ? "text-red-300" : ""}>
                  {audit.lastStatus.replaceAll("_", " ")} · {new Date(audit.lastRunAt).toLocaleString()}
                  {audit.lastDurationMs !== null && " · " + audit.lastDurationMs + " ms"}
                  {audit.lastError && " · " + audit.lastError.message}
                </dd></>}
              </dl>
              {owned && <div className="mt-3 flex flex-wrap gap-2">
                {pending === id ? <>
                  <button type="button" className={hookButton} disabled={locked} onClick={() => setPending(undefined)}>Cancel</button>
                  <button type="button" className={hookButton + " text-red-300"} disabled={locked}
                    onClick={() => { setPending(undefined); remove(row); }}>Confirm removal</button>
                </> : <>
                  <button type="button" className={hookButton} disabled={locked} onClick={() => edit(row)}>
                    <Pencil size={13} />{row.command ? "Edit and review" : "Edit"}
                  </button>
                  <button type="button" className={hookButton} disabled={locked} onClick={() => setPending(id)}>
                    <Trash2 size={13} />Remove
                  </button>
                </>}
              </div>}
            </div>
          </details>
          <SettingsSwitch label={row.displayName} checked={row.enabled}
            disabled={locked || !owned || (!row.enabled && tool === null)}
            onCheckedChange={enabled => toggle({ ...row, enabled })} />
        </div>;
      })}
    </section>)}
  </div>;
}
