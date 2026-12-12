import { useContext, useState, type FormEvent } from "react";
import { ConnectionGroup, connectionAction as secondary, SettingsSwitch } from "@legioncode/client-ui";
import { McpAccount, type Account } from "./account";
import type { McpServer } from "./endpoint";
import { field } from "./styles";
import { notice, useMcpRequest } from "./useMcpRequest";

function TokenInput() {
  return <input name="bearer" type="password" maxLength={4096} autoComplete="off" spellCheck={false}
    className={field} aria-label="Bearer token" placeholder="Bearer token (optional, this tab only)" />;
}

function ServerRow({ account, server }: { account: Account; server: McpServer }) {
  const [message, setMessage] = useState("");
  const [problem, setProblem] = useState("");
  const [saving, setSaving] = useState(false);
  const check = useMcpRequest(server);
  const [removing, setRemoving] = useState(false);
  const authenticated = account.hasBearer(server);

  async function change(action: "enable" | "disable" | "remove") {
    check.cancel("");
    setSaving(true);
    setProblem("");
    setMessage("");
    try { await account.change(server, action); }
    catch (cause) { setProblem(notice(cause)); }
    finally { setSaving(false); }
  }

  function updateToken(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    check.cancel("");
    try {
      account.authorize(server, String(new FormData(event.currentTarget).get("bearer") ?? "").trim());
      event.currentTarget.reset();
      setMessage("Authentication updated. Recheck to verify access.");
      setProblem("");
    } catch (cause) { setProblem(notice(cause)); }
  }

  return <li className="min-w-0 space-y-3 p-5">
    <div className="flex items-center justify-between gap-4">
      <div className="lc-connection-label min-w-0 flex-1">
        <h3 className="break-words font-medium text-white">{server.name}</h3>
        <p className="break-all font-mono text-xs text-zinc-400">{server.endpoint}</p>
      </div>
      <SettingsSwitch label={"Enable " + server.name} checked={server.enabled} disabled={saving}
        onCheckedChange={enabled => void change(enabled ? "enable" : "disable")} />
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <span className="mr-auto text-xs text-zinc-400">
        {!server.enabled ? "Disabled" : authenticated ? "Bearer set for this tab" : "No bearer token"}
      </span>
      {server.enabled && (check.busy
        ? <button className={secondary} type="button" onClick={() => check.cancel()}>Cancel check</button>
        : <button className={secondary} disabled={saving} type="button" onClick={() => {
            setMessage("");
            setProblem("");
            void check.run(signal => account.connect(server, signal), catalog =>
              setMessage("Connected · " + catalog.entries.length + " items" + (catalog.partial ? " (partial catalog)" : "")));
          }}>Recheck</button>)}
      {removing ? <>
        <button className={secondary} type="button" disabled={saving} onClick={() => setRemoving(false)}>Cancel</button>
        <button className={secondary + " text-red-300"} type="button" disabled={saving}
          onClick={() => void change("remove")}>Confirm removal</button>
      </> : <button className={secondary} type="button" disabled={saving} onClick={() => setRemoving(true)}>Remove</button>}
    </div>
    {server.enabled && <details>
      <summary className="cursor-pointer text-sm text-blue-300">Authentication</summary>
      <form className="mt-2 flex gap-2" onSubmit={updateToken}>
        <TokenInput />
        <button className={secondary + " shrink-0"} disabled={saving}>Update</button>
      </form>
      <p className="mt-1 text-xs text-zinc-400">Submit an empty value to clear the token.</p>
    </details>}
    {message && <p role="status" className="text-xs text-zinc-300">{message}</p>}
    {(problem || check.error) && <p role="alert" className="text-amber-300">{problem || check.error}</p>}
  </li>;
}

export function WebMcpSettings() {
  const account = useContext(McpAccount);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  const [adding, setAdding] = useState(false);
  if (!account) return <p>Sign in to configure browser MCP servers.</p>;
  if (account.loading) return <p role="status">Loading servers…</p>;
  if (account.error) return <p role="alert">{account.error}</p>;

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!account || saving) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const value = (key: string) => String(data.get(key) ?? "").trim();
    setSaving(true);
    setProblem("");
    try {
      await account.add(value("label"), value("endpoint"), value("bearer"));
      form.reset();
      setAdding(false);
    } catch (cause) { setProblem(notice(cause)); }
    finally { setSaving(false); }
  }

  const showForm = adding || !account.servers.length;
  return <section className="lc-connections flex min-w-0 flex-col gap-5 text-zinc-100" aria-label="Browser MCP servers">
    <div className="lc-connection-heading flex flex-wrap items-center justify-between gap-4">
      <p className="lc-settings-note min-w-0 flex-1 text-zinc-400">
        Connect directly from this browser using Streamable HTTP. Choose <strong>Add MCP tools</strong> in chat
        to review and run a request.
      </p>
      {!showForm && <button className={secondary} type="button" onClick={() => setAdding(true)}>Add server</button>}
    </div>
    {showForm && <ConnectionGroup title="Add a server">
      <form onSubmit={add} onInput={() => setAdding(true)} className="space-y-4 p-5">
        <label className="block">Server name
          <input className={field + " mt-1"} required name="label" maxLength={64} placeholder="Server name" />
        </label>
        <label className="block">Endpoint URL
          <input className={field + " mt-1"} required name="endpoint" type="url" maxLength={1024}
            autoComplete="off" spellCheck={false} placeholder="https://example.com/mcp" />
        </label>
        <p className="lc-settings-note text-zinc-400">Use HTTPS or loopback HTTP. The server must allow this site via CORS.</p>
        <label className="block space-y-1"><span className="block">Bearer token · optional</span><TokenInput /></label>
        <p className="lc-settings-note text-zinc-400">Names and URLs are saved for your account in this browser.
          Keep secrets out of both fields. Tokens clear on reload, sign-out or disable.</p>
        {problem && <p role="alert" className="text-amber-300">{problem}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          {account.servers.length > 0 && <button type="button" className={secondary} disabled={saving}
            onClick={() => { setAdding(false); setProblem(""); }}>Cancel</button>}
          <button className="rounded-lg bg-zinc-100 px-3 py-2 font-medium text-zinc-950 disabled:opacity-50"
            disabled={saving}>{saving ? "Adding…" : "Add server"}</button>
        </div>
      </form>
    </ConnectionGroup>}
    {account.servers.length > 0 && <ConnectionGroup title="Installed servers">
      <ul className="divide-y divide-white/10">
        {account.servers.map(server => <ServerRow key={JSON.stringify([server.id, server.enabled, server.endpoint])}
          account={account} server={server} />)}
      </ul>
    </ConnectionGroup>}
  </section>;
}
