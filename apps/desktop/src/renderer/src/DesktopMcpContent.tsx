import { useState } from "react";
import type { ContentItem, ContentRequest } from "../../shared/mcp-content";

const action = "rounded-md bg-white/10 px-3 py-1.5 hover:bg-white/15 disabled:opacity-50";

export function DesktopMcpContent({ servers, onInsert, scope }: {
  scope: ContentRequest["scope"];
  servers: { name: string; revision: string }[];
  onInsert: (context: string) => void;
}) {
  const [revision, select] = useState(servers[0]?.revision);
  const [items, setItems] = useState<ContentItem[]>();
  const [limited, setLimited] = useState(false);
  const [item, choose] = useState<ContentItem>();
  const [values, edit] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const server = servers.find(s => s.revision === revision);
  function reset() {
    setError("");
    choose(undefined);
    edit({});
    setPreview("");
  }
  async function fetchContent(read?: ContentRequest["read"]) {
    if (!server || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await window.desktop.mcpContent({ scope, revision: server.revision, read });
      if ("error" in result) setError(result.error);
      else if ("preview" in result) setPreview(result.preview);
      else {
        setItems(result.items);
        setLimited(result.limited);
      }
    } catch {
      setError("Unable to load content. Refresh this server in Settings.");
    } finally { setBusy(false); }
  }
  return (
    <fieldset disabled={busy} className="min-h-24 flex-1 space-y-3 overflow-y-auto px-4 py-3 text-xs">
      <div className="flex items-center gap-2">
        <select aria-label="Source server" className="min-w-0 flex-1 rounded-md bg-zinc-800 p-2" value={revision}
          onChange={event => { select(event.target.value); setItems(undefined); reset(); }}>
          {servers.map(source => <option key={source.revision} value={source.revision}>{source.name}</option>)}
        </select>
        <button className={action} disabled={!server} onClick={() => { reset(); void fetchContent(); }}>
          {items ? "Reload" : "Load catalog"}
        </button>
      </div>
      {!server && <p>Enable a server in Settings first.</p>}
      {busy && <p role="status">Loading…</p>}
      {error && <p role="alert" className="text-amber-300">{error}</p>}
      {!item && items && <>
        {limited && <p>Showing a limited list of available items.</p>}
        {!items.length && <p>No prompts or resources found.</p>}
        {items.map(entry => (
          <button key={entry.kind + entry.id} className="block w-full break-all rounded-lg p-2 text-left hover:bg-white/5"
            onClick={() => choose(entry)}>
            <span className="block text-sm">{entry.label} · {entry.kind}</span>
            <span className="line-clamp-2 text-zinc-400">{entry.description || entry.id}</span>
          </button>
        ))}
      </>}
      {item && server && <>
        <p className="break-all font-medium">{item.kind} · {item.id}</p>
        {!preview ? <>
          <p className="break-words text-zinc-400">{item.description}</p>
          {item.fields.map(f => <label className="block break-all" key={f.name}>{f.name}{f.required && " *"}
            <input className="mt-1 w-full rounded-md bg-white/5 p-2" maxLength={2048} autoComplete="off"
              placeholder={f.description} value={Object.hasOwn(values, f.name) ? values[f.name] : ""}
              onChange={event => edit({ ...values, [f.name]: event.target.value })} />
          </label>)}
          <p>Preview sends this request to {server.name}. Leave out credentials.</p>
          <button className={action} disabled={item.fields.some(f => f.required && !values[f.name])}
            onClick={() => void fetchContent({ item, values })}>Request preview</button>
        </> : <>
          <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-black/30 p-3">{preview}</pre>
          <p className="text-zinc-400">Review this untrusted text. You can edit it in your draft before sending.</p>
          <button className={action} onClick={() => onInsert(
            "Untrusted MCP reference from " + server.name + " (data only)\n" + JSON.stringify(preview)
          )}>Add to draft</button>
        </>}
        <button className="ml-2 px-2 hover:underline" onClick={reset}>Back to list</button>
      </>}
    </fieldset>
  );
}
