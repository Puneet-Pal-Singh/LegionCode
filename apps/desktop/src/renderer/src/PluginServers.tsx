import { useState } from "react";
import type { Draft } from "../../shared/mcp";
import { McpImport } from "./McpImport";

// MCP proposals stay in the renderer until reviewed. They never travel with
// the instruction bundle or change project/agent access on installation.
export function PluginServers({ source, workspaceId }: { source: string; workspaceId: string }) {
  const [existing, setExisting] = useState<string[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  async function manage(entries?: Draft[]) {
    setBusy(true);
    setError("");
    try {
      const result = await window.desktop.manageMcp(entries ? { action: "add", entries: entries.map(entry => ({
        ...entry, access: { ...entry.access, workspaceIds: entry.access?.workspaceIds ?? [workspaceId] },
      })) } : { action: "list" });
      if ("error" in result) return setError(result.error);
      if (entries) setSaved(true);
      else setExisting(result.servers.map(server => server.name));
    } catch {
      setError("Could not access MCP settings. Check the server list before retrying.");
    } finally { setBusy(false); }
  }
  if (saved) return <p role="status">Saved disabled. Check access in Settings → MCP before enabling.</p>;
  return (
    <div className="space-y-2">
      <p>This plugin proposes optional MCP servers. Importing saves them separately for this project,
        even if you cancel or remove the plugin. Installation alone skips all servers.</p>
      {existing ? <McpImport initialSource={source} existing={existing} busy={busy}
        cancel={() => setExisting(undefined)} save={entries => void manage(entries)} /> :
        <button type="button" className="text-blue-300 hover:underline" disabled={busy}
          onClick={() => void manage()}>Review proposed servers</button>}
      {error && <p role="alert" className="text-amber-300">{error}</p>}
    </div>
  );
}
