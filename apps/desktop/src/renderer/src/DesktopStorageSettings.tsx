import { useCallback, useEffect, useRef, useState } from "react";
import type { AppServerClient } from "@legioncode/sdk";
import { LocalSessionExport } from "./LocalSessionExport";
import { FolderOpen, RefreshCw } from "lucide-react";
import type { StorageRequest, StorageResponse } from "../../shared/storage";

const labels = {
  worktrees: "Managed worktrees", artifacts: "Artifacts", visualizations: "Visualizations",
  attachments: "Attachments", exports: "Exports", sessions: "Session exports",
  archived_sessions: "Archived session exports", "turn-diff-snapshots": "Turn snapshots",
  logs: "Logs", tmp: "Temporary files", cache: "Cache", skills: "Personal skills", commands: "Personal commands",
};
function size(bytes: number) {
  const power = bytes ? Math.min(3, Math.floor(Math.log(bytes) / Math.log(1024))) : 0;
  return (bytes / 1024 ** power).toLocaleString(undefined, { maximumFractionDigits: 1 }) + " " + ["B","KB","MB","GB"][power];
}
export function DesktopStorageSettings({ client }: { client?: AppServerClient | null }) {
  const [data, setData] = useState<StorageResponse>();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const run = useCallback(async (command: StorageRequest) => {
    const id = ++generation.current;
    setNotice("");
    setBusy(true);
    try {
      const result = await window.desktop.storage(command);
      if (id !== generation.current || command.action === "reveal") return;
      const next = result.rows ? result : await window.desktop.storage({ action: "inspect" });
      if (id !== generation.current) return;
      setData(next);
      if (result.removed !== undefined) setNotice(result.removed ? "Temporary files cleared." : "No eligible files to remove.");
    } catch {
      if (id === generation.current) setNotice("Storage unavailable. Check folder permissions, available space and LEGIONCODE_HOME.");
    } finally { if (id === generation.current) setBusy(false); }
  }, []);
  useEffect(() => {
    void run({ action: "inspect" });
    return () => { generation.current++; };
  }, [run]);
  const rows = data?.rows ?? [];
  const trees = rows.find(row => row.area === "worktrees");
  return <section aria-label="Device storage" aria-busy={busy}>
    <div className="lc-connection-heading pb-4">
      <div className="min-w-0 flex-1"><h2 className="font-medium">LegionCode home</h2>
        <p className="lc-settings-note break-all">{data?.path ?? (busy ? "Calculating disk usage…" : "Unavailable")}</p>
      </div>
      <button className="lc-key-action" disabled={busy} onClick={() => void run({ action: "inspect" })}>
        <RefreshCw size={14} /> Refresh</button>
      <button className="lc-key-action" disabled={!data || busy} onClick={() => void run({ action: "reveal" })}>Open folder</button>
    </div>
    {notice && <p role="status" className="lc-settings-note">{notice}</p>}
    {data && <>
      <div className="lc-connection-heading border-y border-white/10 py-4">
        <div className="min-w-0 flex-1"><h3 className="font-medium">Worktree location</h3>
          <p className="lc-settings-note truncate" title={trees?.path}>{trees?.path ? trees.path.replace(/\/[a-f0-9]{64}$/, "") : "Folder unavailable"}</p>
          <p className="lc-settings-note">New worktrees use a private folder for this account. Existing checkouts stay in place.</p>
        </div>
        {data.custom && <button className="lc-key-action" disabled={busy} onClick={() => void run({ action: "reset" })}>Use default</button>}
        <button className="lc-key-action" disabled={busy} onClick={() => void run({ action: "choose" })}>Change folder</button>
      </div>
      {client && <LocalSessionExport client={client} refresh={() => void run({ action: "inspect" })} />}
      <div className="lc-connection-heading mt-5 border-t border-white/10 pt-4">
        <h3 className="font-medium">Disk usage</h3>
        <span className="lc-settings-note">{rows.some(row => row.partial) && "At least "}{size(rows.reduce((sum, row) => sum + row.bytes, 0))}</span>
      </div>
      {rows.map(row => <button key={row.area} type="button" title={row.path}
        className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left text-sm hover:bg-white/5 disabled:opacity-60"
        disabled={busy || !row.path} onClick={() => void run({ action: "reveal", area: row.area })}>
        <FolderOpen size={15} className="text-zinc-400" />
        <span className="flex-1">{labels[row.area]}</span>
        <span className="text-xs text-zinc-400">{row.files} {row.files === 1 ? "file" : "files"}</span>
        <span className="w-24 text-right tabular-nums">{row.partial && "≥ "}{size(row.bytes)}</span>
      </button>)}
      <div className="lc-connection-heading mt-4 border-t border-white/10 pt-4">
        <p className="lc-settings-note">Remove LegionCode scratch and cache files older than 24 hours.</p>
        <button className="lc-key-action" disabled={busy} onClick={() => void run({ action: "clear" })}>Clear temporary files</button>
      </div>
      <p className="lc-settings-note mt-4">Local chat database{data.historyBytes !== undefined && " (" + size(data.historyBytes) + ")"} and credentials stay in your protected app profile. Cloud history stays in Cloud.</p>
    </>}
  </section>;
}
