import { useEffect, useState } from "react";
import { LoaderCircle, Pencil, Plus, RotateCw, Trash2 } from "lucide-react";
import {
  HOOK_OBSERVERS, HookDefinitionsClientError, observerTool,
  type HookDefinition, type HookDefinitionsClient, type HookSettingsAuditReadModel,
} from "@legioncode/sdk";
import { HookEditor, hookButton } from "./HookEditor.js";
import { SettingsSwitch } from "./Switch.js";

interface Props {
  workspaceId?: string | null;
  client?: HookDefinitionsClient;
  audits?: readonly HookSettingsAuditReadModel[];
  unavailableReason?: string;
  location?: "hosted" | "local";
}

export function HooksSettingsView({ client, workspaceId, audits, unavailableReason, location = "hosted" }: Props) {
  if (!client || !workspaceId) return <p className="text-sm text-zinc-400">
    {unavailableReason ?? (location === "local" ? "Open a local repository to manage hooks." : "Select a cloud workspace to manage its hooks.")}
  </p>;
  return <WorkspaceHooks key={workspaceId} client={client} workspaceId={workspaceId} audits={audits} location={location} />;
}

function WorkspaceHooks({ client, workspaceId, audits, location }: {
  client: HookDefinitionsClient; workspaceId: string; audits?: readonly HookSettingsAuditReadModel[];
  location: "hosted" | "local";
}) {
  const [rows, setRows] = useState<HookDefinition[]>([]);
  const [editing, setEditing] = useState<HookDefinition | HookDefinition["eventName"] | null>(null);
  const [remove, setRemove] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState<"loading" | "saving" | null>("loading");
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setBusy("loading");
    setError("");
    void client.list(workspaceId, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setRows(result);
      setLoaded(true);
    }).catch(reason => {
      if (!controller.signal.aborted) setError(message(reason));
    }).finally(() => { if (!controller.signal.aborted) setBusy(null); });
    return () => controller.abort();
  }, [client, workspaceId, refresh]);

  function reset() { setEditing(null); setRemove(null); setError(""); }
  async function save(row: HookDefinition, deleting = false) {
    if (busy || row.source !== "user") return;
    setBusy("saving");
    setError("");
    try {
      if (deleting) {
        await client.delete(workspaceId, row.handlerId);
        setRows(old => old.filter(other => other.handlerId !== row.handlerId));
      } else {
        const result = await client.update(workspaceId, row);
        setRows(old => [...old.filter(other => other.handlerId !== row.handlerId), result]);
      }
      reset();
    } catch (reason) { setError(message(reason)); }
    finally { setBusy(null); }
  }

  const locked = !!busy || !!editing;
  return <section className="space-y-5 text-sm" aria-busy={!!busy}>
    <p className="leading-6 text-zinc-400">
      {location === "local"
        ? "Record activity during LegionCode’s local Build turns in this repository."
        : "Record activity during hosted Build turns in this workspace."}{" "}
      Observers report timing and failures in the conversation. They can’t run scripts or grant approvals.
    </p>
    <div className="flex flex-wrap items-center gap-2">
      <h3 className="mr-auto font-medium">{loaded ? rows.filter(row => row.enabled).length + " enabled" : "Workspace hooks"}</h3>
      <button type="button" aria-label="Refresh hooks" className={hookButton} disabled={locked}
        onClick={() => { reset(); setRefresh(value => value + 1); }}>
        {busy === "loading" ? <LoaderCircle size={15} className="animate-spin motion-reduce:animate-none" /> : <RotateCw size={15} />}
      </button>
      <button type="button" className={hookButton} disabled={locked || !loaded}
        onClick={() => { reset(); setEditing("PostToolUse"); }}><Plus size={15} />Add hook</button>
    </div>
    {error && <p role="alert" className="text-red-300">{error}</p>}
    {editing && <HookEditor initialEvent={typeof editing === "string" ? editing : undefined} current={typeof editing === "string" ? undefined : editing} busy={!!busy} cancel={reset} save={row => void save(row)} />}
    {loaded && !rows.length && !editing && <div className="space-y-3 rounded-xl border border-zinc-700/70 p-4">
      <p className="font-medium">Choose when to record activity</p>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))] gap-2">
        {Object.entries(HOOK_OBSERVERS).map(([event, info]) =>
          <button key={event} type="button" className="rounded-lg p-2 text-left hover:bg-white/5"
            disabled={locked} onClick={() => setEditing(event as HookDefinition["eventName"])}>
            <span className="flex items-center gap-2"><Plus size={13} className="text-zinc-500" />{info.label}</span>
            <span className="mt-1 block text-xs leading-5 text-zinc-400">{info.description}</span>
          </button>)}
      </div>
    </div>}
    {rows.length > 0 && <ul className="divide-y divide-zinc-800 rounded-xl border border-zinc-700/70">
      {[...rows].sort((a,b) => a.order - b.order || a.handlerId.localeCompare(b.handlerId)).map(row => {
        const id = row.handlerId;
        const audit = audits?.find(item => item.handlerId === id && item.source === row.source && item.eventName === row.eventName);
        const tool = observerTool(row);
        const owned = row.source === "user";
        const label = row.displayName;
        return <li key={id} className="flex flex-wrap items-center gap-3 px-4 py-4">
          <div className="min-w-0 flex-[1_1_12rem]">
            <div className="break-words font-medium">{label}</div>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-zinc-400">
              <code>{row.eventName}</code>
              {tool && <code className="break-all rounded bg-zinc-800 px-1">{tool}</code>}
              {!owned && <span>Managed by {row.source}</span>}
            </div>
            {tool === null && owned && <p className="mt-1 text-xs text-amber-300">Edit this hook to select an available handler.</p>}
            {audit && <p className={"mt-1 text-xs " + (audit.lastError ? "text-red-300" : "text-zinc-400")}>
              <span className="capitalize">{audit.lastStatus.replaceAll("_", " ")}</span>
              {audit.lastDurationMs !== null && " · " + audit.lastDurationMs + " ms"} · {new Date(audit.lastRunAt).toLocaleString()}
              {audit.lastError && " · " + audit.lastError.message}
            </p>}
          </div>
          {owned ? remove === id ? <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={hookButton} disabled={locked} onClick={reset}>Cancel</button>
            <button type="button" className={hookButton + " text-red-300"} disabled={locked} onClick={() => void save(row, true)}>Confirm removal</button>
          </div> : <div className="flex items-center gap-2">
            <button aria-label={"Edit " + label} type="button" className={hookButton} disabled={locked}
              onClick={() => { reset(); setEditing(row); }}><Pencil size={14} /></button>
            <button aria-label={"Remove " + label} type="button" className={hookButton} disabled={locked}
              onClick={() => setRemove(id)}><Trash2 size={14} /></button>
            <SettingsSwitch label={label} checked={row.enabled} disabled={locked || (!row.enabled && tool === null)}
              onCheckedChange={enabled => void save({ ...row, enabled })} />
          </div> : <span className="text-xs text-zinc-400">{row.enabled ? "Enabled" : "Disabled"}</span>}
        </li>;
      })}
    </ul>}
    <p className="text-xs leading-5 text-zinc-500">
      Changes apply on the next turn.{" "}
      {location === "local"
        ? "Observers work independently of Entire and stay on this device."
        : "To capture checkpoints with Entire, open Hooks in a local Desktop repository."}
    </p>
  </section>;
}

function message(reason: unknown) {
  return reason instanceof HookDefinitionsClientError ? reason.message : "Could not update hooks. Refresh and try again.";
}
