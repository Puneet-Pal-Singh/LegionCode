import { ConnectionGroup, ConnectionTabs, SettingsSwitch } from "@legioncode/client-ui";
import { McpActivityPanel } from "./McpActivityPanel";
import { McpScope, type McpProject } from "./McpScope";
import { Plus, Unplug } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { McpAgentSources, McpRecommendations } from "./McpSources";
import type { Draft, McpCommand, Server } from "../../shared/mcp";
import { button, primary, McpEditor } from "./McpEditor";
import { McpServerAccess } from "./McpServerAccess";
import { McpImport } from "./McpImport";

const tabs = ["Installed", "Discover", "Import", "Activity"] as const;

export function DesktopMcpSettings({ project }: { project?: McpProject }) {
  const [gateway, setGateway] = useState(false);
  const [all, setAll] = useState(!project);
  const workspaceId = all ? undefined : project?.id;
  function saveNew(entries: Draft[]) {
    return run({ action: "add", entries: entries.map(entry => workspaceId && !entry.access?.workspaceIds
      ? { ...entry, access: { ...entry.access, workspaceIds: [workspaceId] } } : entry) });
  }
  const [servers, setServers] = useState<Server[]>();
  const [section, setSection] = useState<typeof tabs[number]>("Installed");
  const [editor, setEditor] = useState<Server | Draft | "add">();
  const editingServer = typeof editor === "object" && "revision" in editor;
  const showProject = editor ? !editingServer : section !== "Activity";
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
    <div className="lc-connections flex min-w-0 flex-col gap-5 text-zinc-100">
      {!editor && <div className="flex flex-wrap items-center justify-between gap-3">
        <ConnectionTabs label="MCP views" options={tabs} value={section} disabled={!!busy}
          onChange={tab => {
            setSection(tab);
            setRemove(undefined);
            setError("");
            if (tab === "Activity") void run({ action: "list" });
          }} />
        <button type="button" className={primary} disabled={!!busy} onClick={() => setEditor("add")}>
          <Plus size={15} /> Add server
        </button>
      </div>}
      {!editor && section === "Installed" && <ConnectionGroup>
        <div className="lc-preference-row flex items-center justify-between gap-5 p-5" data-setting="mcpGateway">
          <div className="lc-preference-copy min-w-0">
            <span className="font-medium">MCP gateway</span>
            <small className="ml-2 rounded-md bg-white/5 px-2 py-0.5 text-zinc-400">Experimental</small>
            <p className="mt-1 text-zinc-400">Share enabled tools across providers in Build on this device.
              Turning this off keeps your servers and stops agent access.</p>
          </div>
          <SettingsSwitch label="MCP gateway" checked={gateway}
            disabled={!servers || (!!busy && busy.action !== "gateway")}
            onCheckedChange={enabled => { if (!busy) void run({ action: "gateway", enabled }); }} />
        </div>
      </ConnectionGroup>}
      {showProject && <label className="flex flex-wrap items-center gap-2 text-zinc-400">
        Add servers to
        <select className="max-w-full truncate rounded-lg border border-white/10 bg-[var(--lc-color-surface-elevated)] px-3 py-2 text-zinc-100"
          disabled={!!busy} value={workspaceId ? "current" : "all"} onChange={event => setAll(event.target.value === "all")}>
          {project && <option value="current">{project.name}</option>}
          <option value="all">All projects</option>
        </select>
        on this device
      </label>}
      {(editor || section === "Installed") && <p className="lc-settings-note leading-6 text-zinc-400">
        Check only servers you trust. A check runs the command with your permissions or contacts the endpoint.
        Each Build call needs your approval.
      </p>}
      {busy?.action === "signIn" && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2">
          Confirm the destination and complete sign-in in your browser.
          <button className={button} onClick={() => run({ action: "cancelSignIn", revision: busy.revision })}>
            Cancel sign-in
          </button>
        </div>
      )}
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
          save={entries => editingServer
            ? run({ action: "edit", revision: editor.revision, entry: entries[0]! })
            : saveNew(entries)}
        />
      ) : (
        <fieldset className="min-w-0 space-y-4" disabled={!!busy}>
          {!servers && busy && <p role="status">Loading servers…</p>}
          {servers?.length === 0 && (
            <div className="lc-catalog-empty rounded-xl border border-white/10 bg-[var(--lc-color-surface)] px-5 py-8 text-center">
              <Unplug size={24} className="mx-auto mb-4 text-zinc-500" />
              <h3 className="text-lg font-semibold">No MCP servers yet</h3>
              <p className="text-zinc-400">
                Add a command or URL, browse recommendations, or import your configuration.
              </p>
              <button type="button" className={button + " mt-3"} onClick={() => setSection("Discover")}>
                Browse recommended servers
              </button>
            </div>
          )}
          {servers && servers.length > 0 && <ConnectionGroup title="Installed servers">
          {servers.map((s) => {
            const { revision, checked } = s;
            const oauth = s.config.type === "http" && s.config.oauth;
            const checking =
              busy?.action === "check" && busy.revision === revision;
            return (
              <section
                key={revision}
                className="min-w-0 space-y-3 p-5"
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
          </ConnectionGroup>}
          {servers && <McpAgentSources servers={servers} add={add} />}
          <details className="leading-6 text-zinc-400">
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
        </fieldset>
      )}
    </div>
  );
}
