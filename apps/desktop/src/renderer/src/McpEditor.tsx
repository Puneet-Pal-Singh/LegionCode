import { useState } from "react";
import { draft, variable, type Draft, type Server } from "../../shared/mcp";
import { importMcp } from "./importMcp";

export const button =
  "inline-flex items-center justify-center gap-2 rounded-lg border border-zinc-700 px-3 py-1.5 font-medium hover:bg-zinc-800 disabled:opacity-50";
export const primary = button + " bg-zinc-100 text-zinc-950 hover:!bg-white";
const field = "ui-input mt-1 block w-full px-3 py-2 font-mono text-sm";
const hint = "text-sm leading-5 text-zinc-400";

function preview({ config }: Draft) {
  const values = config.type === "http" ? config.headers : config.env;
  const masked = Object.fromEntries(
    Object.entries(values).map(([key, value]) => [
      key,
      value.match(variable)?.map(ref => ref.replace(/:-.*\}$/, ":-••••}")).join(" ") || "••••••••",
    ]),
  );
  if (config.type === "stdio") return { ...config, env: masked };
  return {
    ...config,
    url: config.url
      .replace(/([?#]).*$/, "$1••••")
      .replace(/\/\/[^/]+@/, "//••••@"),
    headers: masked,
  };
}

interface Props {
  mode: Server | "add" | "import";
  busy: boolean;
  save: (entries: Draft[]) => void;
  cancel: () => void;
}

export function McpEditor({ mode, busy, save, cancel }: Props) {
  const editing = typeof mode === "object" ? mode : null;
  const [review, setReview] = useState<Draft[]>([]);
  const [http, setHttp] = useState(editing?.config.type === "http");
  const [error, setError] = useState("");
  const importing = mode === "import";
  const config = editing?.config;
  const target = config?.type === "http" ? config.url : config?.command;
  const values = config?.type === "http" ? config.headers : config?.env;
  const label = importing
    ? review.length
      ? "Review import"
      : "Import servers"
    : editing
      ? "Edit server"
      : "Add server";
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
          if (importing) {
            if (review.length) save(review);
            else setReview(importMcp(get("source")));
            return;
          }
          const entries = JSON.parse(get("values") || "{}");
          save([
            draft.parse({
              name: get("name"),
              config: http
                ? { type: "http", url: get("target"), headers: entries }
                : {
                    type: "stdio",
                    command: get("target"),
                    args: JSON.parse(get("args") || "[]"),
                    env: entries,
                  },
            }),
          ]);
        } catch {
          setError(
            importing
              ? "No compatible list found. Check the syntax and include only the server section. Entries with tool restrictions, custom permissions or OAuth cannot be imported."
              : "Use a short server name with letters, numbers, dots, dashes or underscores. Arguments must be a JSON string array and variables a JSON object of strings.",
          );
        }
      }}
    >
      <fieldset disabled={busy} className="min-w-0 space-y-4">
        <h3 className="text-base font-semibold">{label}</h3>
        {importing ? (
          review.length ? (
            <>
              <p className={hint}>
                Review every command and destination. All servers will be saved
                disabled. Checks run only when you request them. Environment and
                header values are masked.
              </p>
              {review.map((entry) => (
                <details
                  key={entry.name}
                  className="rounded-lg border border-zinc-800 p-3"
                >
                  <summary className="cursor-pointer break-all">
                    {entry.name} ·{" "}
                    {entry.config.type === "http"
                      ? "Streamable HTTP"
                      : entry.config.command}
                  </summary>
                  <pre className="mt-3 whitespace-pre-wrap break-all text-xs text-zinc-400">
                    {JSON.stringify(preview(entry), null, 2)}
                  </pre>
                </details>
              ))}
            </>
          ) : (
            <label className="block">
              Paste JSON, JSONC or TOML
              <textarea
                className={field}
                required
                spellCheck={false}
                name="source"
                rows={8}
                maxLength={256000}
                placeholder={
                  '{"mcpServers":{"docs":{"command":"node","args":["/path/server.js"]}}}'
                }
              />
              <span className={hint}>
                T3 Code, Claude, Cursor, OpenCode or Codex. Paste only the MCP
                section. Desktop uses its own time limits.
              </span>
            </label>
          )
        ) : (
          <>
            <label className="block">
              Name
              <input
                required
                name="name"
                maxLength={80}
                className={field}
                defaultValue={editing?.name}
                placeholder="docs"
              />
            </label>
            <div className="flex gap-2">
              {["Local · stdio", "Streamable HTTP"].map((title, index) => (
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
              {!http && (
                <label className="block">
                  Arguments · JSON array
                  <input
                    name="args"
                    spellCheck={false}
                    className={field}
                    defaultValue={
                      config?.type === "stdio"
                        ? JSON.stringify(config.args)
                        : ""
                    }
                    placeholder='["/absolute/path/server.js"]'
                  />
                </label>
              )}
              <label className="block">
                {http ? "Headers" : "Environment"} · JSON object
                <textarea
                  rows={3}
                  name="values"
                  spellCheck={false}
                  className={field}
                  defaultValue={
                    http === (config?.type === "http")
                      ? JSON.stringify(values, null, 2)
                      : ""
                  }
                  placeholder={
                    http
                      ? '{"Authorization":"Bearer ${env:TOKEN}"}'
                      : '{"TOKEN":"{env:TOKEN}"}'
                  }
                />
              </label>
            </div>
            <p className={hint}>
              {
                "Use ${NAME}, ${NAME:-default}, ${env:NAME} or {env:NAME} to read variables at connection time. Keep secrets out of commands, arguments and URLs."
              }{" "}
              {editing &&
                "Leave masked values unchanged to keep them. Saving disables this server until you check it again."}
            </p>
          </>
        )}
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
            {importing && !review.length ? "Review servers" : "Save disabled"}
          </button>
        </div>
      </fieldset>
    </form>
  );
}
