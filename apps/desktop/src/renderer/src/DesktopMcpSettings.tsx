import { Plus, Unplug, Upload } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { McpCommand, Server } from "../../shared/mcp";
import { button, primary, McpEditor } from "./McpEditor";
import { McpServerAccess } from "./McpServerAccess";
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
        Share tools across local Build chats on this device. Type <code>$</code> in the composer to mention an enabled tool. Each call needs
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
            const { revision, checked } = s;
            const checking =
              busy?.action === "check" && busy.revision === revision;
            return (
              <section
                key={revision}
                className="ui-surface-section space-y-4 p-4"
              >
                <McpServerAccess server={s} checking={checking} run={run} />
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
