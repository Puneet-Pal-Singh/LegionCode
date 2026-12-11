import { useContext, useState, type FormEvent } from "react";
import { SettingsSwitch } from "@legioncode/client-ui";
import { McpAccount, type Account } from "./account";
import type { McpServer } from "./endpoint";
import { field, primary, secondary } from "./styles";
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

  return <li className="space-y-3 border-t border-zinc-800 py-5">
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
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
      <button className={secondary} type="button" disabled={saving} onClick={() => void change("remove")}>Remove</button>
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
    } catch (cause) { setProblem(notice(cause)); }
    finally { setSaving(false); }
  }

  return <section className="space-y-5 text-sm text-zinc-300" aria-label="Browser MCP servers">
    <p>Connect directly from this browser using Streamable HTTP. Servers must allow this site via CORS.
      Use HTTPS or loopback HTTP. Choose <strong>Add MCP tools</strong> in chat to review and run a request.</p>
    <form onSubmit={add} className="space-y-3 rounded-xl border border-zinc-800 bg-white/[.02] p-4">
      <h3 className="font-medium text-white">Add a server</h3>
      <input className={field} required name="label" aria-label="Server name" maxLength={64} placeholder="Server name" />
      <input className={field} required name="endpoint" type="url" aria-label="Endpoint URL" maxLength={1024}
        autoComplete="off" spellCheck={false} placeholder="https://example.com/mcp" />
      <TokenInput />
      <p className="text-xs leading-relaxed text-zinc-400">Names and URLs are saved for your account in this browser.
        Never include secrets in either field. Tokens clear on reload, sign-out or disable.</p>
      {problem && <p role="alert" className="text-amber-300">{problem}</p>}
      <button className={primary} disabled={saving}>{saving ? "Adding…" : "Add server"}</button>
    </form>
    {!account.servers.length && <p>No servers saved yet. Add a trusted endpoint, then select Recheck.</p>}
    <ul>{account.servers.map(server => <ServerRow key={JSON.stringify([server.id, server.enabled, server.endpoint])} account={account} server={server} />)}</ul>
  </section>;
}
