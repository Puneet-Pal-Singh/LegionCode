import { useContext, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { dispatchOpenSettingsDialog } from "../../lib/settings-dialog-events";
import { McpAccount, type Account } from "./account";
import type { Catalog } from "./client";
import type { McpServer } from "./endpoint";
import { prepareOperation, reviewedContext, type Entry, type Operation } from "./operations";
import { notice, useMcpRequest } from "./useMcpRequest";

const field = "lc-dialog-control w-full min-w-0 px-3 py-2 text-sm";
const secondary = "lc-dialog-button px-3 py-1.5 text-sm disabled:opacity-40";
const primary = "lc-dialog-primary px-3 py-2 text-sm font-medium";
const codeBlock = "lc-dialog-inset max-h-52 overflow-auto whitespace-pre-wrap break-all p-3 font-mono text-xs leading-relaxed";

type Attach = (value: string) => void;
type Result = Awaited<ReturnType<Catalog["execute"]>>;

export function McpDialog({ close, attach, serverId, tool }: { serverId?: string; tool?: string; close: () => void; attach: Attach }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const account = useContext(McpAccount);
  const servers = account?.servers.filter(server => server.enabled) ?? [];
  const [selection, select] = useState<McpServer | undefined>(() => servers.find(s => s.id === serverId));
  const server = selection && servers.includes(selection) ? selection : undefined;
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  return createPortal(
    <dialog ref={dialog} aria-label="Add MCP context" onCancel={close}
      className="lc-dialog-surface m-auto max-h-[90dvh] w-[min(40rem,94vw)] overflow-auto p-0 text-sm">
      <div className="flex items-center justify-between border-b border-[var(--lc-color-border-subtle)] px-5 py-4">
        <h2 className="text-lg font-semibold">Add MCP context</h2>
        <button type="button" aria-label="Close" className="lc-dialog-icon p-1" onClick={close}><X size={18} /></button>
      </div>
      <div className="space-y-4 p-5">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="mcp-endpoint" className="font-medium">Server</label>
          <button type="button" className="lc-dialog-button px-3 py-1.5" onClick={() => {
            close();
            dispatchOpenSettingsDialog("mcp");
          }}>Manage servers</button>
        </div>
        {account?.loading ? <p>Loading servers…</p> : account?.error ? <p role="alert">{account.error}</p> :
          !servers.length ? <p>Add or enable a server in Settings to browse its tools, prompts and resources.</p> :
          <select id="mcp-endpoint" className={field} value={server?.id ?? ""}
            onChange={event => select(servers.find(item => item.id === event.target.value))}>
            <option value="">Select an enabled server</option>
            {servers.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>}
        {account && server && <ServerBrowser key={server.id} server={server} account={account} attach={attach} tool={server.id === serverId ? tool : undefined} />}
      </div>
    </dialog>,
    document.body,
  );
}

function ServerBrowser({ server, account, attach, tool }: { tool?: string; server: McpServer; account: Account; attach: Attach }) {
  const request = useMcpRequest(server);
  const [catalog, setCatalog] = useState<Catalog>();
  const [search, setSearch] = useState("");
  const [entry, select] = useState<Entry>();
  const [input, edit] = useState("{}");
  const [operation, review] = useState<Operation>();
  const [result, present] = useState<Result>();
  const [problem, setProblem] = useState("");

  function choose(item?: Entry) {
    select(item);
    edit("{}");
    review(undefined);
    setProblem("");
  }

  function reset() {
    request.cancel("");
    setCatalog(undefined);
    present(undefined);
    choose();
  }

  const filtered = catalog?.entries.filter(item =>
    [item.name, item.kind, item.description, item.uri].some(value => value?.toLowerCase().includes(search.toLowerCase())));
  const error = problem || request.error;
  return <>
    <div className="lc-dialog-inset px-3 py-2 text-xs lc-dialog-muted">
      <p className="break-all font-mono text-[var(--lc-color-text-primary)]">{server.endpoint}</p>
      {tool && tool !== "*" && !catalog && <p>Refresh the catalog to review {tool}.</p>}
      <p>{account.hasBearer(server) ? "Uses this tab’s bearer token" : "No bearer token"} · Direct browser request</p>
    </div>
    {error && <p className="text-amber-300" role="alert">{error}</p>}
    {request.busy ? <div className="flex items-center justify-between">
      <span role="status">{operation ? "Waiting for the server…" : "Loading catalog…"}</span>
      <button type="button" className={secondary} onClick={() => request.cancel()}>Cancel</button>
    </div> : request.error ? <button type="button" className={secondary} onClick={reset}>Start over</button>
      : !catalog ? <button type="button" className={primary}
        onClick={() => void request.run(signal => account.connect(server, signal), fresh => {
          setCatalog(fresh);
          if (tool && tool !== "*") choose(fresh.entries.find(e => e.kind === "tool" && e.name === tool));
        }, true)}>
        Connect and browse
      </button> : !entry ? <>
        <input autoComplete="off" type="search" className={field} aria-label="Search MCP catalog"
          placeholder="Search tools, prompts and resources" value={search} onChange={event => setSearch(event.target.value)} />
        {catalog.partial && <p>Showing a partial catalog. Task-only tools are unavailable.</p>}
        {!filtered?.length && <p>{catalog.entries.length ? "No matches." : "No supported items available."}</p>}
        <div className="max-h-[42dvh] space-y-1 overflow-y-auto">
          {filtered?.map((item, index) => <button key={index} type="button" onClick={() => choose(item)}
            className="block w-full rounded-lg px-3 py-2 text-left hover:bg-[var(--lc-color-border-subtle)] focus-visible:bg-[var(--lc-color-border-subtle)]">
            <span className="float-right ml-3 text-xs uppercase lc-dialog-muted">{item.kind}</span>
            <bdi className="break-all font-medium">{item.name}</bdi>
            <span className="block truncate text-xs lc-dialog-muted">{item.description || item.uri}</span>
          </button>)}
        </div>
      </> : result ? <>
        <h3 className="font-medium">{result.failed ? "Tool reported an error" : "Review untrusted server content"}</h3>
        <pre className={codeBlock}>{result.text || "No text returned."}</pre>
        {result.truncated && <p>Only the first 16,000 characters are shown and available to attach.</p>}
        <p className="text-xs lc-dialog-muted">Check for private information and misleading instructions.
          Attaching adds this text to your draft. You decide when to send it.</p>
        <div className="flex flex-wrap justify-between gap-2">
          <button type="button" className={secondary} onClick={reset}>Discard</button>
          <button type="button" className={primary} disabled={result.failed || !result.text.trim()}
            onClick={() => attach(reviewedContext(entry, result.text))}>Attach to draft</button>
        </div>
      </> : operation ? <>
        <h3 className="font-medium">Confirm request to {server.name}</h3>
        <pre className={codeBlock}>{JSON.stringify(operation, null, 2)}</pre>
        <p className="text-amber-200">This sends the request above to the server. Tools can change external data.
          Cancelling cannot undo an action.</p>
        <div className="flex justify-between">
          <button type="button" className={secondary} onClick={() => review(undefined)}>Back</button>
          <button type="button" className={primary} onClick={() => void request.run(
            () => catalog.execute(operation), present,
          )}>{operation.method === "tools/call" ? "Confirm and run tool" : "Confirm and retrieve"}</button>
        </div>
      </> : <>
        <h3 className="break-all font-semibold"><bdi>{entry.name}</bdi></h3>
        <p className="break-words lc-dialog-muted">{entry.description}</p>
        {entry.schema ? <>
          <h4>Input schema</h4>
          <pre className={codeBlock}>{JSON.stringify(entry.schema, null, 2)}</pre>
          <label className="block">Arguments (JSON object)
            <textarea className={field + " mt-1 font-mono"} value={input} rows={5} maxLength={16384}
              spellCheck={false} onChange={event => { edit(event.target.value); setProblem(""); }} />
          </label>
        </> : <pre className={codeBlock}>{entry.uri}</pre>}
        <div className="flex justify-between">
          <button type="button" className={secondary} onClick={() => choose()}>Back</button>
          <button type="button" className={primary} onClick={() => {
            try { review(prepareOperation(entry, input)); }
            catch (cause) { setProblem(notice(cause)); }
          }}>Review request</button>
        </div>
      </>}
  </>;
}
