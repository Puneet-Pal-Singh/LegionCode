import { Plus, Unplug, Upload } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { McpCommand, Server } from "../../shared/mcp";
import { button, primary, McpEditor } from "./McpEditor";
import { McpImport } from "./McpImport";

export function DesktopMcpSettings() {
  const [servers, setServers] = useState<Server[]>();
  const [editor, setEditor] = useState<Server | "add" | "import">();
  const [remove, setRemove] = useState<string>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<McpCommand>();
  const current = useRef(0);
  const run = useCallback(async (request: McpCommand) => {
    const id = ++current.current;
    setError("");
    setBusy(request);
    try {
      const result = await window.desktop.manageMcp(request);
      if (id !== current.current) return;
      if ("error" in result) return setError(result.error);
      setServers(result.servers);
      setEditor(undefined);
      setRemove(undefined);
    } catch {
      if (id === current.current)
        setError(
          "Desktop settings are unavailable. Reopen Settings and try again.",
        );
    } finally {
      if (id === current.current) setBusy(undefined);
    }
  }, []);
  useEffect(() => {
    void run({ action: "list" });
  }, [run]);

  return (
    <div className="space-y-5 text-sm text-zinc-100">
      <p className="max-w-2xl leading-6 text-zinc-400">
        Share tools across local Build chats on this device. Each call needs
        your approval. Checking a connection starts the command with your user
        permissions or contacts the endpoint. Only check servers you trust.
      </p>
      {error && (
        <div
          role="alert"
          className="rounded-lg border border-red-900 bg-red-950/20 p-3 text-red-200"
        >
          {error}{" "}
          {!editor && (
            <button
              className="ml-2 underline"
              onClick={() => run({ action: "list" })}
            >
              Reload list
            </button>
          )}
        </div>
      )}
      {editor === "import" ? (
        <McpImport
          existing={servers?.map(server => server.name) ?? []}
          busy={!!busy}
          cancel={() => { setEditor(undefined); setError(""); }}
          save={entries => run({ action: "add", entries })}
        />
      ) : editor ? (
        <McpEditor
          mode={editor}
          busy={!!busy}
          cancel={() => {
            setEditor(undefined);
            setError("");
          }}
          save={(entries) =>
            run(
              typeof editor === "object"
                ? {
                    action: "edit",
                    revision: editor.revision,
                    entry: entries[0]!,
                  }
                : { action: "add", entries },
            )
          }
        />
      ) : (
        <fieldset className="min-w-0 space-y-4" disabled={!!busy}>
          <div className="flex flex-wrap items-center gap-2">
            <button className={primary} onClick={() => setEditor("add")}>
              <Plus size={15} /> Add server
            </button>
            <button className={button} onClick={() => setEditor("import")}>
              <Upload size={15} /> Import
            </button>
          </div>
          {!servers && busy && <p role="status">Loading servers…</p>}
          {servers?.length === 0 && (
            <div className="ui-surface-section space-y-2 px-5 py-10 text-center">
              <Unplug size={24} className="mx-auto mb-4 text-zinc-500" />
              <p className="font-medium">No MCP servers yet</p>
              <p className="text-zinc-400">
                Add a local command or an HTTP endpoint, or import your existing
                server list.
              </p>
            </div>
          )}
          {servers?.map((s) => {
            const { revision, tools, checked, enabled } = s;
            const checking =
              busy?.action === "check" && busy.revision === revision;
            return (
              <section
                key={revision}
                className="ui-surface-section space-y-4 p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="break-all font-semibold">{s.name}</h3>
                    <p className="mt-1 text-xs text-zinc-400" role="status">
                      {s.config.type === "stdio"
                        ? "Local · stdio"
                        : "Streamable HTTP"}{" "}
                      ·{" "}
                      {checking
                        ? "Checking…"
                        : checked
                          ? "Checked " + new Date(checked).toLocaleString()
                          : "Not checked"}
                    </p>
                  </div>
                  <button
                    className={button}
                    disabled={!tools.length}
                    role="switch"
                    aria-checked={enabled}
                    aria-label={"Enable " + s.name}
                    onClick={() =>
                      run({ action: "toggle", revision, enabled: !enabled })
                    }
                  >
                    <span
                      className={
                        "size-2 rounded-full " +
                        (enabled ? "bg-emerald-400" : "bg-zinc-500")
                      }
                    />
                    {enabled
                      ? "Enabled"
                      : tools.length
                        ? "Confirm & enable"
                        : "Disabled"}
                  </button>
                </div>
                {!!tools.length && (
                  <details>
                    <summary className="cursor-pointer text-zinc-300">
                      {tools.length} {tools.length === 1 ? "tool" : "tools"} ·
                      Review access
                    </summary>
                    <div className="mt-3 max-h-64 divide-y divide-zinc-800 overflow-auto">
                      {tools.map((t) => (
                        <details key={t.name} className="py-2">
                          <summary className="cursor-pointer break-all font-mono text-xs">
                            {t.name}
                          </summary>
                          <p className="my-2 break-words text-zinc-400">
                            {t.description || "No description provided."}
                          </p>
                          <pre className="whitespace-pre-wrap break-all text-xs text-zinc-500">
                            {t.schema}
                          </pre>
                        </details>
                      ))}
                    </div>
                  </details>
                )}
                {checked && !tools.length && (
                  <p className="text-amber-300">
                    Connected, but no tools were returned. Check server
                    permissions and refresh.
                  </p>
                )}
                {enabled && (
                  <p className="text-xs text-zinc-400">
                    Refreshing replaces the tool list and requires confirmation
                    again.
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  {remove === revision ? (
                    <>
                      <span>Remove this server and its stored settings?</span>
                      <button
                        className={button}
                        onClick={() => setRemove(undefined)}
                      >
                        Cancel
                      </button>
                      <button
                        className={button + " text-red-300"}
                        onClick={() => run({ action: "remove", revision })}
                      >
                        Confirm removal
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        className={button}
                        onClick={() => run({ action: "check", revision })}
                      >
                        {checked ? "Refresh tools" : "Check connection"}
                      </button>
                      <button className={button} onClick={() => setEditor(s)}>
                        Edit
                      </button>
                      <button
                        className="ml-auto text-zinc-400 hover:text-red-300"
                        onClick={() => setRemove(revision)}
                      >
                        Remove
                      </button>
                    </>
                  )}
                </div>
              </section>
            );
          })}
        </fieldset>
      )}
    </div>
  );
}
