import { McpActivityPanel } from "./McpActivityPanel";
import { McpScope, type McpProject } from "./McpScope";
import { Plus, Unplug } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { McpAgentSources, McpRecommendations } from "./McpSources";
import type { Draft, McpCommand, Server } from "../../shared/mcp";
import { button, primary, McpEditor } from "./McpEditor";
import { McpServerAccess } from "./McpServerAccess";
import { McpImport } from "./McpImport";

export function DesktopMcpSettings({ project }: { project?: McpProject }) {
  const [gateway, setGateway] = useState(false);
  const [all, setAll] = useState(!project);
  const workspaceId = all ? undefined : project?.id;
  function saveNew(entries: Draft[]) {
    return run({ action: "add", entries: entries.map(entry => workspaceId && !entry.access?.workspaceIds
      ? { ...entry, access: { ...entry.access, workspaceIds: [workspaceId] } } : entry) });
  }
  const [servers, setServers] = useState<Server[]>();
  const [section, setSection] = useState("Installed");
  const [editor, setEditor] = useState<Server | Draft | "add">();
  const [needsInput, setNeedsInput] = useState(false);
  function add(entry: Draft, missing = false) {
    const names = new Set(servers?.map(server => server.name));
    let name = entry.name;
    for (let i = 2; names.has(name); i++) name = entry.name.slice(0, 76) + "-" + i;
    setNeedsInput(missing);
    setEditor({ ...entry, name });
  }
  const [remove, setRemove] = useState<string>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<McpCommand>();
  const signingIn = useRef<string | undefined>(undefined);
  const current = useRef(0);
  const run = useCallback(async (request: McpCommand) => {
    const id = ++current.current;
    setError("");
    setBusy(request);
    signingIn.current = request.action === "signIn" ? request.revision : undefined;
    try {
      const result = await window.desktop.manageMcp(request);
      if (id !== current.current) return;
      if ("error" in result) return setError(result.error);
      setServers(result.servers);
      setGateway(result.gatewayEnabled);
      if (request.action === "add" || request.action === "edit") setSection("Installed");
      setNeedsInput(false);
      setEditor(undefined);
      setRemove(undefined);
    } catch {
      if (id === current.current)
        setError(
          "Desktop settings are unavailable. Reopen Settings and try again.",
        );
    } finally {
      if (id === current.current) {
        signingIn.current = undefined;
        setBusy(undefined);
      }
    }
  }, []);
  useEffect(() => {
    void run({ action: "list" });
    return () => {
      current.current++;
      const revision = signingIn.current;
      if (revision) void window.desktop.manageMcp({ action: "cancelSignIn", revision }).catch(() => undefined);
    };
  }, [run]);

  return (
    <div className="space-y-5 text-sm text-zinc-100">
      {!editor && <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-white/10 pb-2">
        {["Installed", "Discover", "Import", "Activity"].map(tab => (
          <button key={tab} type="button" disabled={!!busy} aria-pressed={section === tab}
            className={"border-b-2 py-1 " + (section === tab ? "border-zinc-200 font-medium" : "border-transparent text-zinc-400 hover:text-white")}
            onClick={() => { setSection(tab); setRemove(undefined); setError(""); if (tab === "Activity") void run({ action: "list" }); }}>{tab}</button>
        ))}
        <button className={primary + " ml-auto"} disabled={!!busy} onClick={() => setEditor("add")}>
          <Plus size={15} /> Add server
        </button>
      </div>}
      {!editor && section === "Installed" && <div className="ui-surface-section flex items-center gap-5 p-4">
        <div className="flex-1">
          <h3 className="font-medium">MCP gateway <span className="ml-1 text-xs text-zinc-400">Experimental</span></h3>
          <p className="mt-1 text-xs leading-5 text-zinc-400">Use enabled servers across model providers in LegionCode Build on this device. Turning it off stops agent access and keeps your settings.</p>
        </div>
        <button role="switch" aria-label="MCP gateway" aria-checked={gateway} disabled={!servers || !!busy}
          onClick={() => run({ action: "gateway", enabled: !gateway })}
          className={"flex h-6 w-10 items-center rounded-full p-1 " + (gateway ? "justify-end bg-blue-500" : "bg-zinc-600")}>
          <span className="size-4 rounded-full bg-white" />
        </button>
      </div>}
      {section !== "Activity" && (!editor || typeof editor !== "object" || !("revision" in editor)) && <label className="flex flex-wrap items-center gap-2 text-xs text-zinc-400">
        Add servers to
        <select className="max-w-full rounded-md bg-zinc-800 px-2 py-1.5 text-zinc-100"
          disabled={!!busy} value={workspaceId ? "current" : "all"} onChange={event => setAll(event.target.value === "all")}>
          {project && <option value="current">{project.name}</option>}
          <option value="all">All projects</option>
        </select>
        on this device
      </label>}
      {(editor || section === "Installed") && <p className="max-w-2xl leading-6 text-zinc-400">
        Each Build call needs
        your approval. Checking a connection starts the command with your user
        permissions or contacts the endpoint. Only check servers you trust.
      </p>}
      {busy?.action === "signIn" && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2">
          Confirm the destination and complete sign-in in your browser.
          <button className={button} onClick={() => run({ action: "cancelSignIn", revision: busy.revision })}>
            Cancel sign-in
          </button>
        </div>
      )}
      <details className="max-w-2xl text-xs leading-5 text-zinc-400">
        <summary className="cursor-pointer text-zinc-200">Using tools and finding your settings</summary>
        <p className="mt-2">Check a connection, review the tools and confirm access. In Build, open the
          composer’s attachment menu and choose Add MCP tools to narrow access or turn it off for a message.
          Type <code>/mcp</code> to browse, <code>$server:tool</code> to attach a checked tool,
          <code> /prompts</code> for reference material or <code>/webmcp</code> for open tabs.
          Describe the task in chat and review the exact arguments when the agent requests a call.</p>
        <p className="mt-2">Desktop encrypts servers and sign-ins in <code>provider-credentials/mcp.enc</code>
          {" "}inside this device’s app data folder. Imports leave your source files unchanged.
          WebMCP tools belong to an open browser tab and expire on navigation.</p>
      </details>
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
      {!editor && section === "Activity" ? (
        <McpActivityPanel servers={servers ?? []} busy={!!busy} refresh={() => void run({ action: "list" })} />
      ) : !editor && section === "Discover" ? (
        <McpRecommendations servers={servers ?? []} add={add} />
      ) : !editor && section === "Import" ? (
        <McpImport
          existing={servers?.map(server => server.name) ?? []}
          busy={!!busy}
          cancel={() => { setSection("Installed"); setError(""); }}
          save={saveNew}
        />
      ) : editor ? (
        <McpEditor
          mode={editor}
          needsInput={needsInput}
          busy={!!busy}
          cancel={() => {
            setEditor(undefined);
            setNeedsInput(false);
            setError("");
          }}
          save={entries => typeof editor === "object" && "revision" in editor
            ? run({ action: "edit", revision: editor.revision, entry: entries[0]! })
            : saveNew(entries)}
        />
      ) : (
        <fieldset className="min-w-0 space-y-4" disabled={!!busy}>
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
            const oauth = s.config.type === "http" && s.config.oauth;
            const checking =
              busy?.action === "check" && busy.revision === revision;
            return (
              <section
                key={revision}
                className="ui-surface-section space-y-4 p-4"
              >
                <McpServerAccess server={s} checking={checking} run={run} />
                <McpScope server={s} project={project} run={run} />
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
                      {oauth && (
                        <button className={s.signedIn ? button : primary}
                          onClick={() => run({ action: s.signedIn ? "disconnect" : "signIn", revision })}>
                          {s.signedIn ? "Disconnect and forget" : "Sign in with browser"}
                        </button>
                      )}
                      <button
                        className={button}
                        disabled={!!oauth && !s.signedIn}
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
          {servers && <McpAgentSources servers={servers} add={add} />}
        </fieldset>
      )}
    </div>
  );
}
