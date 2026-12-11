import { Activity, Check, CircleStop, Clipboard, GitBranch, MessageSquareText, RotateCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { HooksSettingsView } from "@legioncode/client-ui";
import { HookDefinitionSchema, type HookDefinitionsClient } from "@legioncode/sdk";
import { WorkspaceIdSchema } from "@repo/platform-protocol";
import type { EntireCommand, EntireStatus } from "../../shared/entire-connector";

const setup = 'PATH="$HOME/.local/bin:$PATH" entire enable --agent legioncode --local --skip-push-sessions --no-init-repo';
const reconnect = 'PATH="$HOME/.local/bin:$PATH" entire agent add legioncode --force';
const button = "inline-flex min-h-8 items-center justify-center gap-2 rounded-lg border border-zinc-700 px-3 text-xs font-medium text-zinc-200 hover:bg-white/5 disabled:opacity-50";
const statusText = {
  missing: "Not installed", installed: "Ready to enable", connected: "Connected",
  inactive: "Capture paused", changed: "Needs attention", unavailable: "Unavailable",
};

type LocalScope = { workspaceId: string; grantedAt: string };

export function DesktopEntireSettings({ scope }: { scope: LocalScope | null }) {
  const [showObservers, setShowObservers] = useState(false);
  if (!scope) return <p className="text-sm text-zinc-400">Open a local Git repository to manage hooks.</p>;
  return (
    <div className="space-y-5">
      <div className="lc-segmented" role="group" aria-label="Local hooks">
        <button type="button" aria-pressed={!showObservers} onClick={() => setShowObservers(false)}>
          <GitBranch size={15} aria-hidden="true" />Entire
        </button>
        <button type="button" aria-pressed={showObservers} onClick={() => setShowObservers(true)}>
          <Activity size={15} aria-hidden="true" />Workspace observers
        </button>
      </div>
      <div hidden={showObservers}><EntireCheckpoints {...scope} /></div>
      <div hidden={!showObservers}><LocalObservers {...scope} /></div>
    </div>
  );
}

function LocalObservers({ workspaceId, grantedAt }: LocalScope) {
  const client = useMemo<HookDefinitionsClient>(() => {
    const grant = () => ({ workspaceId: WorkspaceIdSchema.parse(workspaceId), grantedAt });
    return {
      async list() {
        return HookDefinitionSchema.array().parse(await window.desktop.localHooks({ ...grant(), operation: "list" }));
      },
      async update(_, definition) {
        const rows = await window.desktop.localHooks({ ...grant(), operation: "update", definition });
        return HookDefinitionSchema.parse(rows.find(row => row.handlerId === definition.handlerId));
      },
      async delete(_, handlerId) {
        await window.desktop.localHooks({ ...grant(), operation: "delete", handlerId });
      },
    };
  }, [workspaceId, grantedAt]);
  return <HooksSettingsView client={client} workspaceId={workspaceId} location="local" />;
}

function EntireCheckpoints({ workspaceId, grantedAt }: LocalScope) {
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
      if (current === version.current) setError("Could not update the connector. Check your project and try again.");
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
  return (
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
      <ol className="space-y-0">
        {([
          [GitBranch, "Session start", "Identify the conversation when its first Build turn starts."],
          [MessageSquareText, "Prompt submitted", "Send the prompt to Entire before the agent edits files."],
          [CircleStop, "Turn ending", "Save the final answer and changed paths for the next Git commit."],
        ] as const).map(([Icon, label, detail], index) =>
          <li key={label} className="relative flex gap-3 pb-5 last:pb-0">
            {index < 2 && <span className="absolute bottom-0 left-4 top-8 border-l border-zinc-700" />}
            <span className="flex size-8 shrink-0 items-center justify-center rounded-full border border-zinc-700 text-zinc-300"><Icon size={15} /></span>
            <div><div className="font-medium">{label}</div><p className="mt-0.5 text-xs leading-5 text-zinc-400">{detail}</p></div>
          </li>)}
      </ol>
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
}
