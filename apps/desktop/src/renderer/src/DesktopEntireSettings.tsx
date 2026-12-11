import { Check, ChevronDown, CircleStop, Clipboard, GitBranch, MessageSquareText, RotateCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { HooksSettingsView } from "@legioncode/client-ui";
import type { HookDefinition, HookDefinitionsClient } from "@legioncode/sdk";
import { WorkspaceIdSchema } from "@repo/platform-protocol";
import { LocalHookRowSchema, LocalHooksResultSchema } from "../../shared/local-hooks";
import { entireCommands, type EntireCommand, type EntireStatus } from "../../shared/entire-connector";

const setup = 'PATH="$HOME/.local/bin:$PATH" entire enable --agent legioncode --local --skip-push-sessions --no-init-repo';
const reconnect = 'PATH="$HOME/.local/bin:$PATH" entire agent add legioncode --force';
const button = "inline-flex min-h-8 items-center justify-center gap-2 rounded-lg border border-zinc-700 px-3 text-xs font-medium text-zinc-200 hover:bg-white/5 disabled:opacity-50";
const statusText = {
  missing: "Not installed", installed: "Ready to enable", connected: "Connected",
  inactive: "Capture paused", changed: "Needs attention", unavailable: "Unavailable",
};

type LocalScope = { workspaceId: string; grantedAt: string };

export function DesktopEntireSettings({ scope, projectName }: { scope: LocalScope | null; projectName?: string }) {
  if (!scope) return <p className="text-sm text-zinc-400">Open a local Git repository to manage hooks.</p>;
  return <LocalHooks {...scope} projectName={projectName} />;
}

function localClient(workspaceId: string, grantedAt: string, scope: "user" | "project") {
  const grant = { workspaceId: WorkspaceIdSchema.parse(workspaceId), grantedAt, scope };
  async function save(operation: "update" | "choose-command", definition: HookDefinition) {
    const rows = await window.desktop.localHooks({ ...grant, operation, definition });
    return LocalHookRowSchema.parse(rows.find(row => row.handlerId === definition.handlerId));
  }
  return {
    async list() {
      return LocalHooksResultSchema.parse(await window.desktop.localHooks({ ...grant, operation: "list" }));
    },
    update: (_workspace: string, definition: HookDefinition) => save("update", definition),
    chooseCommand: (definition: HookDefinition) => save("choose-command", definition),
    async delete(_workspace: string, handlerId: string) {
      await window.desktop.localHooks({ ...grant, operation: "delete", handlerId });
    },
  } satisfies HookDefinitionsClient & { chooseCommand(definition: HookDefinition): Promise<HookDefinition> };
}

function LocalHooks({ workspaceId, grantedAt, projectName }: LocalScope & { projectName?: string }) {
  const clients = useMemo(() => ({
    user: localClient(workspaceId, grantedAt, "user"),
    project: localClient(workspaceId, grantedAt, "project"),
  }), [workspaceId, grantedAt]);
  const [status, setStatus] = useState<EntireStatus>();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const version = useRef(0);
  const run = useCallback(async (operation: EntireCommand["operation"]) => {
    if (!workspaceId || !grantedAt) return;
    const current = ++version.current;
    setBusy(true);
    setError("");
    setCopied(false);
    setConfirm(false);
    try {
      const result = await window.desktop.entire({
        operation, workspaceId: WorkspaceIdSchema.parse(workspaceId), grantedAt,
      });
      if (current === version.current) setStatus(result);
    } catch {
      if (current === version.current) {
        setStatus(undefined);
        setError("Could not update the connector. Check your project and try again.");
      }
    } finally {
      if (current === version.current) setBusy(false);
    }
  }, [workspaceId, grantedAt]);

  useEffect(() => {
    void run("status");
    return () => { version.current++; };
  }, [run]);

  const connected = status === "connected";
  const command = status === "changed" ? reconnect : setup;
  const content = (
    <section className="space-y-5 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-base font-semibold">Entire checkpoints</h3>
        <span role="status" className={connected ? "text-emerald-300" : "text-zinc-400"}>
          {status ? statusText[status] : busy ? "Checking…" : "Check failed"}
        </span>
        <button type="button" aria-label="Refresh Entire status" className={button + " ml-auto"}
          disabled={busy} onClick={() => void run("status")}>
          <RotateCw size={14} className={busy ? "animate-spin motion-reduce:animate-none" : ""} />
        </button>
      </div>
      <p className="text-zinc-400">Link local Build conversations to Git commits in this repository. Plan runs and external agents use their own settings.</p>
      <div className="lc-hook-groups">
        {([
          [GitBranch, "SessionStart", "Identify the conversation when its first Build turn starts."],
          [MessageSquareText, "UserPromptSubmit", "Send the prompt to Entire before the agent edits files."],
          [CircleStop, "Stop", "Save the final answer and changed paths for the next Git commit."],
        ] as const).map(([Icon, event, detail]) =>
          <section key={event}>
            <header><Icon size={18} /><div><strong>{event}</strong><small>{detail}</small></div></header>
            <div className="lc-hook-row">
              <details>
                <summary><span>Entire</span><ChevronDown size={16} /></summary>
                <div className="lc-hook-properties"><dl>
                  <dt>Hook type</dt><dd>{event}</dd>
                  <dt>Command</dt><dd><code>entire hooks legioncode {entireCommands[event]}</code></dd>
                  <dt>Timeout</dt><dd>10s</dd>
                </dl></div>
              </details>
            </div>
          </section>)}
      </div>
      <div className="space-y-3 rounded-xl border border-zinc-700/70 p-4">
        {status !== "unavailable" && (
          <p className="text-xs leading-5 text-zinc-300">
            Entire installs Git hooks. Commit from the terminal while they’re enabled.
            Desktop’s reviewed commit action can’t run them. Keep <code>~/.local/bin</code>,
            Node.js and Entire on your terminal’s <code>PATH</code>.
          </p>
        )}
        {status === "missing" && <>
          <p>Install the connector in <code>~/.local/bin</code> on this Mac.</p>
          <button type="button" className={button} disabled={busy} onClick={() => void run("install")}>Install connector</button>
        </>}
        {(status === "installed" || status === "changed") && <>
          <p>{status === "changed" ? "Verify your Entire and Node installations, then reconnect in the repository terminal." :
            "Run this in the repository terminal to enable Entire’s Git hooks, then refresh the status above."}</p>
          <div className="flex items-start gap-2 rounded-lg bg-black/25 p-3">
            <code className="min-w-0 flex-1 break-words text-xs leading-5 text-zinc-200">{command}</code>
            <button aria-label="Copy setup command" type="button" className={button} onClick={async () => {
              try { await navigator.clipboard.writeText(command); setCopied(true); }
              catch { setError("Select the command and copy it manually."); }
            }}>{copied ? <Check size={14} /> : <Clipboard size={14} />}</button>
          </div>
          {status === "installed" && <p className="text-xs text-zinc-400">The setup command requests local storage and disables automatic checkpoint uploads. If Entire is already enabled, use <code>entire agent add legioncode</code> instead.</p>}
        </>}
        {connected && <p>Start a local Build turn. Run <code>entire status</code> to check capture.</p>}
        {status === "inactive" && (
          <p>This repository still has a local connection, but Entire or its external agents are disabled.
            Enable both in Entire and refresh, or disconnect to revoke access.</p>
        )}
        {(connected || status === "changed" || status === "inactive") && <div className="flex flex-wrap gap-2">
          {confirm && <p className="w-full text-xs text-zinc-400">Stop future deliveries here? Saved transcripts, checkpoints and Git hooks will remain.</p>}
          <button type="button" className={button} disabled={busy} onClick={() => confirm ? void run("disconnect") : setConfirm(true)}>
            {confirm ? "Confirm disconnect" : "Disconnect"}
          </button>
          {confirm && <button type="button" className={button} onClick={() => setConfirm(false)}>Cancel</button>}
        </div>}
        {status === "unavailable" && <p>Check that the workspace is still granted and ~/.local/bin is writable, then refresh.</p>}
        {!status && !error && <p className="text-zinc-400">Checking this repository’s connector…</p>}
      </div>
      <p className="text-xs leading-5 text-zinc-400">Entire can store sensitive conversation text. Review its settings before sharing checkpoints. The connector excludes image bytes, tool output and model reasoning.</p>
      {error && <p role="alert" className="text-red-300">{error}</p>}
    </section>
  );
  return <HooksSettingsView
    client={clients.project} profileClient={clients.user} location="local"
    workspaceId={workspaceId} projectName={projectName}
    plugin={{
      name: "Entire", content, refresh: () => void run("status"),
      onClose: () => { setConfirm(false); setCopied(false); },
      summary: connected ? Object.keys(entireCommands).length + " hooks · Connected" : status ? statusText[status] : busy ? "Checking…" : "Check failed",
    }}
  />;
}
