import { CloudPullRequest, type CloudDraftTarget } from "./CloudPullRequest.js";
import { InspectionContext, useDescription, type Controller, type Inspect, type Changes, type Stats } from "./useCloudDescription.js";
export { InspectionContext, type Inspect } from "./useCloudDescription.js";
import { cloudInspectionAccess } from "./cloudInspectionAccess.js";
import { CloudAccessRow } from "./CloudAccessRow.js";
import type { DesktopStatus } from "./useCloudDesktop.js";
import { PrivateReview } from "./PrivateReview.js";
import { CloudConnections } from "./CloudConnections.js";
import { lazy, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { EnvironmentSummaryRow } from "./EnvironmentTab.js";
import { FileDiff, GitBranch, Maximize2, Minimize2, Monitor, X } from "lucide-react";
import { AppServerClientError, type AppServerClient } from "@legioncode/sdk";
import { runIdFromTurnId } from "@repo/platform-protocol";
import { SectionHeading, summaryActionClass, summaryIconClass, summaryRowClass, summarySectionsClass } from "./SummaryRows.js";
import { CloudDesktop } from "./CloudDesktop.js";

const ChangesReview = lazy(() => import("./CloudChangesReview.js"));

export type CheckoutInspector = {
  client: AppServerClient;
  workspaceId?: string | null;
  turnId?: string | null;
  account: string;
  recoveryUserId?: string | null;
  sessionId: string;
  runId?: string;
  reviewRunId?: string | null;
  repository: string;
};
type Panel = { name: string; index: number | null; scope: Inspect; returnFocus?: HTMLElement };
export function useCloudInspection(target?: CheckoutInspector) {
  const [viewer, updateViewer] = useState<{ scope: Inspect; status: DesktopStatus }>();
  const [current, select] = useState<Panel>();
  const [results, setResults] = useState<{scope:Inspect; stats:Record<number,Stats>}>();
  const { client, sessionId, runId, repository, account } = target ?? {};
  const inspect = useCallback<Inspect>(async operation => {
    if (!client || !account || !repository || !sessionId) throw new Error("No Cloud session selected.");
    try {
      return await client.inspectCheckout({ sessionId, runId, operation });
    } catch (error) {
      // A hot-reloaded renderer may still have a pre-details IPC validator.
      // Retry just this idempotent read. Never replay an input or a write.
      if (operation.kind !== "describe" || !operation.details ||
          !(error instanceof AppServerClientError) || error.code !== "transport") throw error;
      return client.inspectCheckout({ sessionId, runId, operation: { kind: "describe" } });
    }
  }, [client, account, repository, sessionId, runId]);
  // Bind panels and cached results to the exact authenticated client and checkout.
  const scope = inspect;
  const [draft, setDraft] = useState<CloudDraftTarget>();
  const { workspaceId, recoveryUserId, turnId, reviewRunId: expectedRunId = runId } = target ?? {};
  // Recovery follows the selected reply, independently of the live checkout.
  const recoveryTarget = useMemo(() => client && account && recoveryUserId && sessionId && workspaceId && repository
    ? { client, sessionId, workspaceId, userId: recoveryUserId } : undefined,
    [client, account, recoveryUserId, sessionId, workspaceId, repository]);
  const reviewRunId = useMemo(() => {
    if (!turnId || !expectedRunId) return null;
    try {
      const derived = runIdFromTurnId(turnId);
      return derived === expectedRunId ? derived : null;
    } catch { return null; }
  }, [turnId, expectedRunId]);
  const reviewDraft = useMemo(() => client && sessionId && repository && reviewRunId && workspaceId && turnId &&
    client.publishHostedWorkspaceDraft
    ? () => setDraft({ client, sessionId, repository, runId: reviewRunId, workspaceId, turnId })
    : undefined, [client, sessionId, repository, reviewRunId, workspaceId, turnId]);
  const desktopStatus = viewer?.scope === scope ? viewer.status : undefined;
  const report = useCallback((status: DesktopStatus) => updateViewer({ scope, status }), [scope]);
  const panel = current?.scope === scope ? current : undefined;
  useEffect(() => {
    select(undefined);
    setResults(undefined);
    updateViewer(undefined);
  }, [scope]);
  useEffect(() => { setDraft(undefined); }, [scope, workspaceId, turnId, reviewRunId]);
  const remember = useCallback((index: number, { additions, deletions, truncated, branch }: Changes) => {
    setResults(last => ({ scope, stats: { ...(last?.scope === scope ? last.stats : {}), [index]: { additions, deletions, truncated, branch } } }));
  }, [scope]);
  const value = useMemo<Controller | null>(() => client && account && repository && sessionId ? {
    inspect, sessionId, turnId, repository, recoveryTarget, reviewDraft, preview: !runId, selected: panel?.index,
    desktopStatus: panel?.index === null ? desktopStatus :
      desktopStatus === "connected" ? "closed" : desktopStatus === "connecting" ? undefined : desktopStatus,
    stats: results?.scope === scope ? results.stats : {},
    show: (index, name, returnFocus) => {
      if (index === null && panel?.index !== null) report("connecting");
      select({ index, name, scope, returnFocus });
    },
  } : null, [client, account, sessionId, turnId, recoveryTarget, reviewDraft, inspect, repository, runId, panel, results, scope, desktopStatus, report]);
  return {
    draftDialog: draft && draft.client === client && draft.sessionId === sessionId &&
      draft.workspaceId === workspaceId && draft.turnId === turnId && draft.runId === reviewRunId &&
      draft.repository === repository ? <CloudPullRequest target={draft} close={() => setDraft(undefined)} /> : null,
    value, dismiss: () => select(undefined),
    view: panel && value ? <InspectorPanel key={JSON.stringify([panel.index, panel.name])} panel={panel} inspect={inspect}
      report={report} preview={value.preview} close={() => {
        select(undefined);
        requestAnimationFrame(() => panel.returnFocus?.focus());
      }} remember={remember} /> : null,
  };
}

// Keep repository inspection separate from the immutable, primary turn diff.
export function useCloudReviewSources(visible: boolean) {
  const controller = useContext(InspectionContext);
  const result = useDescription(visible && !controller?.preview ? controller?.inspect : undefined);
  if (!controller || !result?.data) return undefined;
  const names = result.data.repositories.length ? result.data.repositories : [controller.repository];
  return {
    names,
    emptyLabel: names.length > 1
      ? "No primary repository changes in this reply. Choose a repository in Changes source to review its checkout."
      : undefined,
    open(index: number) {
      const name = names[index];
      if (name) controller.show(index, name);
    },
  };
}

export function CloudLauncherInspection() {
  const controller = useContext(InspectionContext);
  const { data, failed } = useDescription(controller?.inspect) ?? {};
  if (!controller) return null;
  const access = cloudInspectionAccess(data, controller.preview, Boolean(failed));
  return <DesktopEntry controller={controller} reason={access.desktop} />;
}

function DesktopEntry({ controller, reason, close, trigger }: {
  controller: Controller; reason?: string; close?: () => void; trigger?: RefObject<HTMLButtonElement | null>;
}) {
  const status = controller.desktopStatus;
  const summary = {
    closed: "Desktop viewing ended.",
    disconnected: "Desktop disconnected.",
    unavailable: "Desktop unavailable.",
    connected: "Viewing the Cloud desktop.",
    connecting: "Connecting to the desktop…",
  };
  return <div title="Browser and terminal access requires control of the full desktop.">
    <CloudAccessRow icon={Monitor} label="Desktop"
      reason={reason} open={button => {
        controller.show(null, "Desktop", trigger?.current ?? button);
        close?.();
      }} />
    {status && <p role="status" className="px-2.5 py-1 text-[length:var(--lc-text-meta)] text-zinc-400">
      {summary[status]}
    </p>}
  </div>;
}

export function InspectionMenu({ close, children, branch, trigger }: {
  trigger?: RefObject<HTMLButtonElement | null>;
  close: () => void; children: ReactNode; branch: string;
}) {
  const controller = useContext(InspectionContext);
  const { data, failed } = useDescription(controller?.inspect) ?? {};
  if (!controller) return null;
  const access = cloudInspectionAccess(data, controller.preview, Boolean(failed));
  const repos = data?.repositories.length ? data.repositories : controller.preview ? [] : [controller.repository];
  const row = summaryRowClass + " " + summaryActionClass;
  return <div className={summarySectionsClass}>
    {!data?.setupEnvironmentId && repos.length > 0 && <section>
      <SectionHeading>Changes</SectionHeading>
      {repos.map((fullName, index) => {
        const stats = controller.stats[index];
        const name = fullName.split("/").pop() || fullName;
        const ref = stats?.branch || data?.revisions?.[index]?.slice(0, 8) || (!index && !controller.preview ? branch : "");
        return <button type="button" key={fullName} title={fullName}
          className={row + (controller.selected === index ? " bg-white/10" : "")}
          onClick={() => { controller.show(index, fullName, trigger?.current ?? undefined); close(); }}>
          <GitBranch className={summaryIconClass} /><span className="min-w-0 flex-1 truncate">{name}{ref && " · " + ref}</span>
          {stats && !stats.truncated && <Totals stats={stats} />}
        </button>;
      })}
    </section>}
    {failed && <p role="alert" className="px-2.5 py-1 text-[length:var(--lc-text-meta)] text-zinc-400">Could not load environment repositories.</p>}
    {data && data.repositories.length > 0 && !data.snapshotId &&
      <p className="px-2.5 text-xs text-zinc-400">Limited snapshot details. Update the Desktop host to apply settings to this chat.</p>}
    {children}
    <EnvironmentSummaryRow sessionId={controller.sessionId} close={close} pinned={data} failed={failed} pending={!data && !failed} hasRun={!controller.preview}
      connections={<CloudConnections key={data?.snapshotId ?? "no-snapshot"} access={access} inspect={controller.inspect} />}>
      <DesktopEntry controller={controller} reason={access.desktop} close={close} trigger={trigger} />
    </EnvironmentSummaryRow>
  </div>;
}

function Totals({stats}: {stats: Stats}) {
  return <span className="flex shrink-0 gap-1 text-[length:var(--lc-text-meta)] tabular-nums"><span className="text-green-400">+{stats.additions}</span><span className="text-red-400">−{stats.deletions}</span></span>;
}

function InspectorPanel({panel, inspect, preview, close, remember, report}: {
  report: (status: DesktopStatus) => void;
  panel: Panel; inspect: Inspect; preview: boolean; close: () => void; remember: (index:number, result:Changes) => void;
}) {
  const [expanded, expand] = useState(false);
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { closeButton.current?.focus(); }, []);
  const desktop = panel.index === null;
  const Icon = desktop ? Monitor : FileDiff;
  const title = desktop ? panel.name : "Changes";
  return <aside aria-label={title} onKeyDown={event => {
    if (event.key === "Escape" && !event.defaultPrevented) {
      event.stopPropagation();
      close();
    }
  }} className={"flex min-h-0 flex-col border-l border-white/10 bg-[var(--lc-color-background)] text-zinc-100 " +
    (expanded ? "fixed inset-0 z-50" : "w-[min(46vw,760px)] shrink-0 max-lg:fixed max-lg:inset-0 max-lg:z-40")}>
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-white/10 px-4">
      <Icon size={16}/><h2 className="flex-1 text-[15px]">{title}</h2>
      {preview && <span className="text-xs text-zinc-400">Isolated setup preview</span>}
      <button type="button" className="rounded-lg p-2 hover:bg-white/10" aria-label={expanded ? "Restore panel" : "Expand panel"} onClick={() => expand(!expanded)}>
        {expanded ? <Minimize2 size={15}/> : <Maximize2 size={15}/>}
      </button>
      <button type="button" className="rounded-lg p-2 hover:bg-white/10" ref={closeButton} aria-label={"Close " + title} onClick={close}><X size={16}/></button>
    </header>
    {panel.index === null ? <CloudDesktop inspect={inspect} report={report}/> :
      <Review live={!preview} inspect={inspect} index={panel.index} name={panel.name} remember={remember}/>}
  </aside>;
}

function Review({inspect, index, name, remember, live}: {
  live: boolean;
  inspect: Inspect; index: number; name: string; remember: (index:number, result:Changes) => void;
}) {
  const [base, setBase] = useState<"start" | "head">("start");
  const [revision, refresh] = useState(0);
  const [result, show] = useState<Changes>();
  const [saved, showSaved] = useState<Changes>();
  const [error, fail] = useState("");
  useEffect(() => {
    let active = true;
    show(undefined);
    fail("");
    void inspect({ kind: "changes", index, base }).then(data => {
      if (!active || data.kind !== "changes") return;
      show(data);
      if (base === "start") remember(index, data);
    }).catch(() => { if (active) fail("Review unavailable. Check checkout access and try again."); });
    return () => { active = false; };
  }, [inspect, index, base, revision, remember]);
  return <Suspense fallback={<p role="status" className="m-auto text-sm text-zinc-400">Loading review…</p>}>
    {live && <PrivateReview inspect={inspect} index={index} changes={base === "start" ? result : undefined}
      showingSaved={Boolean(saved)} onShowSaved={showSaved} />}
    <ChangesReview key={saved ? "saved" : base} name={name} result={saved ?? result}
      saved={Boolean(saved)} error={saved ? "" : error} base={base}
      changeBase={setBase} refresh={() => refresh(value => value + 1)} />
  </Suspense>;
}
