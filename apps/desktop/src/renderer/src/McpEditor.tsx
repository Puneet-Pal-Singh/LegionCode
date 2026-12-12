import { McpConnectionFields, readConnectionFields } from "./McpConnectionFields";
import { useState } from "react";
import { draft, maskedMcpValue, variable, type Draft, type Server } from "../../shared/mcp";

export const button =
  "inline-flex items-center justify-center gap-2 rounded-lg border border-zinc-700 px-3 py-1.5 font-medium hover:bg-zinc-800 disabled:opacity-50";
export const primary = button + " bg-zinc-100 text-zinc-950 hover:!bg-white";
const field = "ui-input mt-1 block w-full px-3 py-2 font-mono text-sm";
const hint = "text-sm leading-5 text-zinc-400";

interface Props {
  mode: Server | Draft | "add";
  needsInput?: boolean;
  busy: boolean;
  save: (entries: Draft[]) => void;
  cancel: () => void;
}

export function McpEditor({ mode, busy, save, cancel, needsInput }: Props) {
  const editing = typeof mode === "object" ? mode : null;
  const [http, setHttp] = useState(editing?.config.type === "http");
  const [error, setError] = useState("");
  const config = editing?.config;
  const initial = config?.type === "http" ? config.oauth : undefined;
  const [oauth, setOAuth] = useState(!!initial);
  const target = config?.type === "http" ? config.url : config?.command;
  const values = config?.type === "http" ? config.headers : config?.env;
  const label = editing && "revision" in editing ? "Edit server" : "Add server";
  return (
    <form
      className="ui-surface-section p-5"
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const get = (key: string) => String(data.get(key) ?? "").trim();
        setError("");
        try {
          const entries = readConnectionFields(data, http);
          const rawArgs = String(data.get("args") ?? "");
          const args = rawArgs ? rawArgs.split(/\r?\n/) : [];
          const cwd = get("cwd");
          if (!http && cwd && !cwd.startsWith("/") && cwd !== maskedMcpValue &&
              cwd.matchAll(variable).next().value?.index !== 0) {
            setError("Use an absolute working directory or start it with an environment variable.");
            return;
          }
          if (!http && needsInput && config?.type === "stdio" &&
              (args.some(arg => !arg.trim()) || (!args.length && config.args.includes("")))) {
            setError("Fill in the missing arguments. For a command without arguments, add a new server manually.");
            return;
          }
          const limits = {
            pool: data.has("pool"), loginEnv: data.has("loginEnv"),
            startupTimeoutMs: Number(get("startupTimeoutMs")) || undefined,
            catalogTimeoutMs: Number(get("catalogTimeoutMs")) || undefined,
            toolTimeoutMs: Number(get("toolTimeoutMs")) || undefined,
          };
          save([
            draft.parse({
              name: get("name"), access: editing?.access,
              config: http
                ? {
                    type: "http", ...limits, url: get("target"), headers: entries,
                    oauth: oauth ? {
                      clientId: get("clientId") || undefined,
                      scope: get("scope") || undefined,
                    } : undefined,
                  }
                : {
                    type: "stdio", ...limits, cwd: cwd || undefined,
                    command: get("target"),
                    args,
                    env: entries,
                  },
            }),
          ]);
        } catch {
          setError(
            http && oauth
              ? "Check the server name, public HTTPS URL, optional public client ID, space-separated scopes and headers. Remove manual authentication and URL parameters."
              : "Use a short server name with letters, numbers, dots, dashes or underscores. Check the command or URL and use unique variable and header names.",
          );
        }
      }}
    >
      <fieldset disabled={busy} className="min-w-0 space-y-4">
        <h3 className="text-base font-semibold">{label}</h3>
        {needsInput && <p className="text-amber-300">Some values were omitted for privacy. Review the command, arguments and empty fields before saving.</p>}
        <label className="block">
          Name
          <input
            required
            name="name"
            maxLength={80}
            className={field}
            autoFocus defaultValue={editing?.name}
            placeholder="docs"
          />
        </label>
        <div className="flex gap-2">
          {["Command", "URL"].map((title, index) => (
            <button
              key={title}
              type="button"
              aria-pressed={http === Boolean(index)}
              className={http === Boolean(index) ? primary : button}
              onClick={() => setHttp(Boolean(index))}
            >
              {title}
            </button>
          ))}
        </div>
        <div key={String(http)} className="space-y-4">
          <label className="block">
            {http ? "Endpoint" : "Command"}
            <input
              name="target"
              required
              spellCheck={false}
              className={field}
              defaultValue={
                http === (config?.type === "http") ? target : ""
              }
              placeholder={
                http ? "https://example.com/mcp" : "/usr/local/bin/node"
              }
            />
          </label>
          {http && (
            <>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={oauth} onChange={e => setOAuth(e.target.checked)} />
                Sign in with OAuth
              </label>
              {oauth && (
                <div className="space-y-3">
                  <p className={hint}>
                    Save a public HTTPS endpoint without query parameters or manual authorization.
                    Sign in from the server list. Editing this server forgets the previous sign-in.
                  </p>
                  <label className="block">
                    Public client ID · optional
                    <input name="clientId" className={field} defaultValue={initial?.clientId}
                      placeholder="Leave blank for dynamic registration" spellCheck={false} />
                  </label>
                  <label className="block">
                    Scopes · optional
                    <input name="scope" className={field} defaultValue={initial?.scope}
                      placeholder="Space-separated scopes" spellCheck={false} />
                  </label>
                </div>
              )}
            </>
          )}
          {!http && (
            <label className="block">
              Arguments, one per line
              <textarea rows={3}
                name="args"
                spellCheck={false}
                className={field}
                defaultValue={
                  config?.type === "stdio"
                    ? config.args.join("\n")
                    : ""
                }
                placeholder="/absolute/path/server.js"
              />
            </label>
          )}
          {!http && <label className="block">Working directory · optional
              <input name="cwd" className={field} placeholder="/absolute/path"
                defaultValue={config?.type === "stdio" ? config.cwd : undefined} />
          </label>}
          <label className="flex items-center gap-2">
            <input type="checkbox" name="loginEnv" defaultChecked={config?.loginEnv} />
            Read referenced variables{http ? "" : " and PATH"} from my login shell
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" name="pool" defaultChecked={config?.pool !== false} />
            Reuse this connection until idle for one minute
          </label>
          <McpConnectionFields http={http} values={http === (config?.type === "http") ? values : undefined} />
        </div>
        <details>
          <summary className="cursor-pointer text-zinc-300">Timeouts in milliseconds</summary>
          <div className="mt-3 grid gap-2 sm:grid-cols-3">
            {(["startupTimeoutMs", "catalogTimeoutMs", "toolTimeoutMs"] as const).map((key, i) =>
              <label key={key}>{["Startup", "Catalog", "Tool call"][i]}
                <input type="number" min={1000} max={120000} name={key} className={field}
                  defaultValue={config?.[key]} placeholder={i === 2 ? "20000" : "8000"} />
              </label>)}
          </div>
        </details>
        <p className={hint}>
          {
            "Use ${NAME}, ${NAME:-default}, ${env:NAME} or {env:NAME} to read variables at connection time. Keep secrets out of commands, arguments and URLs."
          }{" "}
          {editing && "revision" in editing &&
            "Leave masked values unchanged to keep them. Saving disables this server until you check it again."}
        </p>
        {error && (
          <p role="alert" className="text-red-300">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={cancel} className={button}>
            Cancel
          </button>
          <button className={primary}>
            Save disabled
          </button>
        </div>
      </fieldset>
    </form>
  );
}
