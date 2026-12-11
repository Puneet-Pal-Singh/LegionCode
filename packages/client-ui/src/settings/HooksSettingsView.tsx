import { useEffect, useState, type ReactNode } from "react";
import { Folder, Plus, Puzzle, RotateCw, Settings } from "lucide-react";
import {
  HookDefinitionsClientError, type HookDefinition, type HookDefinitionsClient,
  type HookSettingsAuditReadModel,
} from "@legioncode/sdk";
import { HookEditor, hookButton } from "./HookEditor.js";
import { HookRows, type HookRow } from "./HookRows.js";
import { HookSourceDialog } from "./HookSourceDialog.js";

type Client = HookDefinitionsClient & {
  chooseCommand?(definition: HookDefinition): Promise<HookRow | undefined>;
};

interface Props {
  workspaceId?: string | null;
  projectName?: string;
  client?: Client;
  profileClient?: Client;
  audits?: readonly HookSettingsAuditReadModel[];
  unavailableReason?: string;
  location?: "hosted" | "local";
  plugin?: { name: string; summary: string; content: ReactNode; refresh(): void; onClose?(): void };
}

export function HooksSettingsView({
  client, profileClient, workspaceId, projectName, audits, unavailableReason, plugin, location = "hosted",
}: Props) {
  const [refresh, setRefresh] = useState(0);
  const [learn, setLearn] = useState(false);
  if (!client || !workspaceId) return <p className="text-sm text-zinc-400">
    {unavailableReason ?? (location === "local" ? "Open a local Git repository to manage hooks." : "Select a cloud workspace to manage its hooks.")}
  </p>;
  return <div className="lc-hooks">
    <header><h3>Hooks</h3>
      <button type="button" title="Refresh hooks" aria-label="Refresh hooks"
        onClick={() => { setRefresh(value => value + 1); plugin?.refresh(); }}><RotateCw size={17} /></button>
    </header>
    <p>Manage lifecycle hooks from {plugin ? "config and enabled plugins" : "this workspace"}.{" "}
      <button type="button" aria-expanded={learn} onClick={() => setLearn(!learn)}>Learn more</button>
    </p>
    {learn && <p className="mt-3">
      Build turns run matching hooks in order. Expand a hook to see its action, filters and timeout.
      Open Hook stats in a conversation to inspect its runs. Changes apply to the next turn.{" "}
      {profileClient ? "User config applies to all local projects on this device. Project hooks apply only to the current repository."
        : "Hosted hooks record activity. Use local Desktop settings to connect Entire."}
    </p>}
    {profileClient && <section>
      <h4>From Config</h4>
      <HookSource key={"user-" + workspaceId} title="User config" profile client={profileClient}
        workspaceId={workspaceId} refresh={refresh} />
    </section>}
    <section>
      <h4>From Projects</h4>
      <HookSource key={workspaceId} title={projectName || (location === "local" ? "Current project" : "Cloud workspace")}
        client={client} workspaceId={workspaceId} refresh={refresh} audits={audits} />
    </section>
    {plugin && <section>
      <h4>From Plugins</h4>
      <HookSourceDialog title={plugin.name} subtitle={projectName ?? "Current project"} summary={plugin.summary} icon={Puzzle} onClose={plugin.onClose}>
        {plugin.content}
      </HookSourceDialog>
    </section>}
  </div>;
}

function HookSource({ client, workspaceId, title, profile, audits, refresh }: {
  client: Client; workspaceId: string; title: string; profile?: boolean;
  audits?: readonly HookSettingsAuditReadModel[]; refresh: number;
}) {
  const [rows, setRows] = useState<HookRow[]>([]);
  const [editing, setEditing] = useState<HookRow | "new" | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"loading" | "saving" | null>("loading");
  const [loaded, setLoaded] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setBusy("loading");
    setLoaded(false);
    setError("");
    void client.list(workspaceId, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setRows(result);
      setLoaded(true);
    }).catch(reason => {
      if (!controller.signal.aborted) setError(message(reason));
    }).finally(() => { if (!controller.signal.aborted) setBusy(null); });
    return () => controller.abort();
  }, [client, workspaceId, refresh, revision]);

  function reset() { setEditing(null); if (loaded) setError(""); }
  async function save(row: HookRow, operation: "delete" | "update" | "command") {
    if (busy || row.source !== "user") return;
    setBusy("saving");
    setError("");
    try {
      if (operation === "delete") {
        await client.delete(workspaceId, row.handlerId);
        setRows(old => old.filter(other => other.handlerId !== row.handlerId));
      } else {
        // Pins are privileged host state. Never send them back as part of an edit.
        const { command: _pin, ...definition } = row;
        const result = operation === "command"
          ? await client.chooseCommand?.(definition)
          : await client.update(workspaceId, definition);
        if (!result) { setError("Command selection cancelled. Nothing was saved."); return; }
        setRows(old => [...old.filter(other => other.handlerId !== row.handlerId), result]);
      }
      reset();
    } catch (reason) { setError(message(reason)); }
    finally { setBusy(null); }
  }

  const count = rows.length + (rows.length === 1 ? " hook" : " hooks");
  return <HookSourceDialog title={title} icon={profile ? Settings : Folder}
    subtitle={profile ? "All local projects" : client.chooseCommand ? "This project on this device" : "Current cloud workspace"}
    summary={busy === "loading" ? "Loading…" : loaded ? count : "Could not load hooks"}
    onClose={() => { if (busy !== "saving") reset(); }}>
    {error && <p role="alert" className="mb-3 text-sm text-red-300">{error}</p>}
    {!loaded ? busy ? <p role="status">Loading hooks…</p> :
      <button className={hookButton} onClick={() => setRevision(value => value + 1)}>Try again</button>
      : editing ? <HookEditor current={editing === "new" ? undefined : editing}
        canChooseCommand={!!client.chooseCommand} busy={!!busy} cancel={reset}
        save={(row, command) => void save(row, command ? "command" : "update")} />
      : <>
        {rows.length ? <HookRows rows={rows} audits={audits} locked={!!busy} edit={setEditing}
          toggle={row => void save(row, "update")} remove={row => void save(row, "delete")} />
          : <p className="lc-settings-note">No hooks yet. Choose an event to start recording activity during Build turns.</p>}
        <div className="mt-4 flex justify-end">
          <button type="button" className={hookButton} disabled={!!busy} onClick={() => setEditing("new")}>
            <Plus size={15} />Add hook
          </button>
        </div>
      </>}
  </HookSourceDialog>;
}

function message(reason: unknown) {
  if (reason instanceof HookDefinitionsClientError) return reason.message;
  if (reason instanceof Error && reason.message.includes("Command selection cancelled")) return "Command selection cancelled. Nothing was saved.";
  return "Could not update hooks. Refresh and try again.";
}
