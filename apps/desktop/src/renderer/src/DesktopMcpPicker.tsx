import { DesktopMcpContent } from "./DesktopMcpContent";
import { Globe, Plug, Search, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { LocalTurnConfiguration } from "@legioncode/sdk";
import type { ContentRequest, PickerServer } from "../../shared/mcp-content";

type Selection = LocalTurnConfiguration["mcpTools"];
type Reference = NonNullable<Selection>[number];
type Source = PickerServer & { origin?: string };
const same = (a: Reference, b: Reference) =>
  a.revision === b.revision && a.server === b.server && a.tool === b.tool;
const matches = (servers: Source[], ref: Reference) => servers.some(s =>
  s.name === ref.server && s.revision === ref.revision && s.tools.some(t => t.name === ref.tool));

type Scope = ContentRequest["scope"];

async function sources(scope: Scope, discover = false, preview = false) {
  const [reply, pages] = await Promise.all([
    window.desktop.mcpPicker({ scope, preview }),
    preview ? [] : window.desktop.listWebMcp(discover),
  ]);
  const servers: Source[] = "servers" in reply ? reply.servers : [];
  const hint = "error" in reply || preview ? ""
    : !reply.installed ? "Add a server in Settings, check its connection and enable the MCP gateway."
    : !reply.gatewayEnabled ? "Turn on the MCP gateway in Settings to use installed tools."
    : !servers.some(server => server.tools.length)
      ? "No installed tools are available here. Review tool permissions for this project and provider in Settings."
      : "";
  return { servers: [...servers, ...pages], error: "error" in reply ? reply.error : "", hint, count: pages.length };
}

export async function loadMcpTools(scope: Scope) {
  const { servers, error } = await sources(scope);
  const items = servers.flatMap(({ name, origin, tools, revision }) => tools.map(tool => ({
    server: name, revision, origin, tool: tool.name, description: tool.description,
  })));
  return error ? { items, warning: error } : items;
}

export async function validateAttachments(selection: Selection, scope: Scope) {
  if (!selection?.length) return;
  const { servers, error } = await sources(scope);
  const stale = selection.find(ref => !matches(servers, ref));
  if (stale && error) throw new Error(error + " Could not verify " + stale.server + " / " + stale.tool + ". Retry or remove it before sending.");
  if (stale) throw new Error(stale.server + " / " + stale.tool + " changed or disconnected. Reattach it or remove it before sending.");
}

const action = "lc-dialog-button px-2.5 py-1.5 text-xs disabled:opacity-50";
const toggleClass = "rounded-lg px-2.5 py-1.5 text-xs hover:bg-[var(--lc-color-surface-elevated)] aria-pressed:bg-[var(--lc-color-border-subtle)] disabled:opacity-50";
type Props = {
  scope: Scope;
  selection: Selection;
  build: boolean;
  onChange: (selection: Selection) => void;
  onManage?: () => void;
  onInsert: (context: string) => void;
  showContent?: boolean;
  scanWeb?: boolean;
  onClose: () => void;
};

export function DesktopMcpPicker({ scope, selection, build, onChange, onManage, onClose, onInsert, showContent, scanWeb }: Props) {
  const [content, setContent] = useState(Boolean(showContent));
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState(selection);
  const [catalog, setCatalog] = useState<Source[]>([]);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [hint, setHint] = useState("");
  const [scanned, setScanned] = useState(false);
  const [empty, setEmpty] = useState(false);
  const [request, setRequest] = useState(scanWeb ? 1 : 0);
  const completedScan = useRef(0);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  useEffect(() => {
    let active = true;
    setBusy(true);
    // Returning from a prompt preview should read the current page snapshots,
    // without scanning every open tab again.
    const discover = !content && request > completedScan.current;
    void sources(scope, discover, content).then(result => {
      if (!active) return;
      if (discover) completedScan.current = request;
      setCatalog(result.servers);
      setScanned(request > 0);
      setEmpty(!result.count);
      setError(result.error);
      setHint(result.hint);
    }).catch(() => {
      if (!active) return;
      setCatalog([]);
      setScanned(false);
      setHint("");
      setError("Unable to load tools. Reopen this picker to retry.");
    })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [request, scope, content]);

  const stale = selected?.filter(ref => !matches(catalog, ref)) ?? [];
  const search = query.trim().toLowerCase();
  const results = catalog.map(server => ({
    ...server, tools: server.tools.filter(tool =>
      [server.name, server.origin, tool.name, tool.description].join(" ").toLowerCase().includes(search)),
  })).filter(server => server.tools.length);
  const toggle = (ref: Reference) => setSelected(current => current?.some(t => same(t, ref))
    ? current.filter(t => !same(t, ref)) : [...(current ?? []), ref]);

  return (
    <dialog ref={dialog} aria-labelledby="mcp-picker-title" onCancel={onClose}
      className="lc-dialog-surface m-auto w-[min(32rem,94vw)] p-0 text-sm">
      <div className="flex max-h-[80vh] flex-col">
        <div className="flex items-center gap-2 px-4 pt-3">
          <Plug size={16} />
          <h2 id="mcp-picker-title" className="flex-1 font-medium">MCP for this message</h2>
          <button className="lc-dialog-icon px-2.5 py-1.5" aria-label="Close" onClick={onClose}><X size={16} /></button>
        </div>
        <div className="flex gap-1 px-3 py-2">
          <button className={toggleClass} aria-pressed={!content}
            onClick={() => setContent(false)}>Tools</button>
          <button className={toggleClass} aria-pressed={content} disabled={busy}
            onClick={() => setContent(true)}>Prompts & resources</button>
        </div>
        {content ? busy ? <p className="p-4">Loading servers…</p> :
          error ? <p role="alert" className="p-4 text-xs text-red-300">{error}</p> :
          <DesktopMcpContent scope={scope} servers={catalog.filter(s => !s.origin)} onInsert={onInsert} /> : <>
        <p className="px-4 pt-1 text-xs leading-5 lc-dialog-muted">
          {build ? "Pick tools to limit this message to your selection. Each call needs your approval."
            : "Switch to Build in the composer to attach tools. Plan has no MCP access."}
        </p>
        <label className="lc-dialog-control mx-4 mt-3 flex items-center gap-2 px-3 py-2 focus-within:ring-1 focus-within:ring-[var(--lc-color-focus)]">
          <Search size={14} />
          <input autoFocus aria-label="Search tools" placeholder="Search tools or servers" value={query}
            className="w-full bg-transparent outline-none" onChange={event => setQuery(event.target.value)} />
        </label>
        <div className="flex flex-wrap gap-1 border-b border-[var(--lc-color-border-subtle)] px-3 py-2">
          <button disabled={!build} aria-pressed={selected === undefined} className={toggleClass}
            onClick={() => setSelected(undefined)}>All enabled</button>
          <button disabled={!build} aria-pressed={selected?.length === 0} className={toggleClass}
            onClick={() => setSelected([])}>No MCP</button>
          <button className={action + " ml-auto flex items-center gap-1.5"} disabled={busy}
            onClick={() => setRequest(n => n + 1)}><Globe size={13} />Find WebMCP tools</button>
        </div>
        <div className="min-h-20 flex-1 overflow-y-auto px-3 py-2">
          {error && <p role="alert" className="p-2 text-xs text-red-300">{error}</p>}
          {busy ? <p role="status" className="p-3 lc-dialog-muted">Loading tools…</p> : <>
            {hint && !scanned && <p role="status" className="p-2 text-xs lc-dialog-muted">{hint}</p>}
            {scanned && empty && <p role="status" className="p-2 text-xs lc-dialog-muted">
              No WebMCP tools found. Open a compatible secure page in the app browser and try again.
            </p>}
            {stale.map(ref => <button key={ref.revision + ref.tool} onClick={() => toggle(ref)}
              className="block break-all rounded-lg px-2.5 py-1.5 text-xs text-amber-300 hover:bg-amber-300/10">Remove unavailable {ref.server} / {ref.tool} ×</button>)}
            {search && !results.length && catalog.some(server => server.tools.length) && <div className="p-5 text-center text-xs lc-dialog-muted">
              No tools match this search.
            </div>}
            {results.map(server => (
              <fieldset key={server.revision} disabled={!build} className="mb-2 min-w-0">
                <legend className="break-all px-2 py-1.5 text-xs font-medium lc-dialog-muted">{server.origin ?? server.name}
                  {server.origin && " · " + server.name}</legend>
                {server.tools.map(tool => {
                  const ref = { server: server.name, revision: server.revision, tool: tool.name };
                  const checked = selected?.some(t => same(t, ref)) ?? false;
                  return (
                    <label key={tool.name} className="flex cursor-pointer items-start gap-3 rounded-lg p-2 hover:bg-[var(--lc-color-border-subtle)]">
                      <input type="checkbox" checked={checked} onChange={() => toggle(ref)}
                        disabled={!checked && selected?.length === 32} className="mt-1 accent-[var(--lc-color-focus)]" />
                      <span className="min-w-0 break-words">
                        <span className="block break-all">{tool.name}</span>
                        <span className="line-clamp-2 text-xs lc-dialog-muted" title={tool.description}>{tool.description}</span>
                      </span>
                    </label>
                  );
                })}
              </fieldset>
            ))}
          </>}
        </div>
        </>}
        <div className="border-t border-[var(--lc-color-border-subtle)] p-3">
          {!content && <p className="px-1 pb-2 text-xs lc-dialog-muted">WebMCP tools must be selected individually. They expire when you leave the page.</p>}
          <div className="flex flex-wrap items-center gap-1">
            {onManage && <button className={action} onClick={onManage}>Manage servers</button>}
            <button className={action + " ml-auto"} onClick={onClose}>Cancel</button>
            {!content && <button className="lc-dialog-primary px-3 py-1.5 text-xs font-medium"
              disabled={!build || busy || stale.length > 0} onClick={() => onChange(selected)}>
              {selected?.length ? "Attach " + selected.length + (selected.length === 32 ? " (limit)" : "") : "Apply"}
            </button>}
          </div>
        </div>
      </div>
    </dialog>
  );
}

export function McpDraftChips({ selection, onChange, onOpen }: {
  selection: NonNullable<Selection>; onChange?: Props["onChange"]; onOpen?: () => void;
}) {
  return (
    <div className="flex max-h-24 flex-wrap gap-1 overflow-y-auto px-2 pt-2 text-xs">
      {(selection.length ? selection : [null]).map(ref => {
        const name = ref ? ref.server + " / " + ref.tool : "MCP off";
        return <span key={name} className="flex max-w-full items-center gap-1 rounded-md bg-white/10 px-2 py-1">
          <Plug size={12} className="shrink-0" />
          <button className="truncate hover:underline" title={name} onClick={onOpen} disabled={!onOpen}>{name}</button>
          {onChange && <button aria-label={"Remove " + name} className="p-0.5 hover:text-white"
            onClick={() => onChange(ref ? selection.filter(t => !same(t, ref)) : undefined)}><X size={12} /></button>}
        </span>;
      })}
    </div>
  );
}
