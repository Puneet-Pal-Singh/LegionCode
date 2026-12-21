import { PrivateReview } from "./PrivateReview.js";
import { CloudConnections } from "./CloudConnections.js";
import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { EnvironmentSummaryRow } from "./EnvironmentTab.js";
import { FileDiff, GitBranch, Maximize2, Minimize2, Monitor, X } from "lucide-react";
import { AppServerClientError, type AppServerClient } from "@legioncode/sdk";
import type { CloudInspection, CloudInspectionResult } from "@repo/platform-protocol";
import { SectionHeading, summaryActionClass, summaryIconClass, summaryRowClass } from "./SummaryRows.js";
import { CloudDesktop } from "./CloudDesktop.js";

const ChangesReview = lazy(() => import("./CloudChangesReview.js"));

export type CheckoutInspector = {
  client: Pick<AppServerClient, "inspectCheckout">;
  account: string;
  sessionId: string;
  runId?: string;
  repository: string;
};
export type Inspect = (operation: CloudInspection) => Promise<CloudInspectionResult>;
type Changes = Extract<CloudInspectionResult, { kind: "changes" }>;
type Panel = { name: string; index: number | null; scope: string };
type Stats = Pick<Changes, "additions" | "deletions" | "branch" | "truncated">;
type Controller = {
  sessionId?: string;
  inspect: Inspect;
  repository: string;
  preview: boolean;
  show: (index: number | null, name: string) => void;
  stats: Record<number, Stats>;
  selected?: number | null;
};
export const InspectionContext = createContext<Controller | null>(null);

export function useCloudInspection(target?: CheckoutInspector) {
  const [current, select] = useState<Panel>();
  const [results, setResults] = useState<{scope:string; stats:Record<number,Stats>}>();
  const { client, sessionId, runId, repository, account } = target ?? {};
  const scope = JSON.stringify([account, sessionId, runId]);
  const panel = current?.scope === scope ? current : undefined;
  useEffect(() => {
    select(undefined);
    setResults(undefined);
  }, [scope]);
  const inspect = useCallback<Inspect>(async operation => {
    if (!client || !sessionId) throw new Error("No Cloud session selected.");
    try {
      return await client.inspectCheckout({ sessionId, runId, operation });
    } catch (error) {
      // A hot-reloaded renderer may still have a pre-details IPC validator.
      // Retry just this idempotent read. Never replay an input or a write.
      if (operation.kind !== "describe" || !operation.details ||
          !(error instanceof AppServerClientError) || error.code !== "transport") throw error;
      return client.inspectCheckout({ sessionId, runId, operation: { kind: "describe" } });
    }
  }, [client, sessionId, runId]);
  const remember = useCallback((index: number, { additions, deletions, truncated, branch }: Changes) => {
    setResults(last => ({ scope, stats: { ...(last?.scope === scope ? last.stats : {}), [index]: { additions, deletions, truncated, branch } } }));
  }, [scope]);
  const value = useMemo<Controller | null>(() => client && repository ? {
    inspect, sessionId, repository, preview: !runId, selected: panel?.index,
    stats: results?.scope === scope ? results.stats : {},
    show: (index, name) => select({ index, name, scope }),
  } : null, [client, inspect, repository, runId, panel, results, scope]);
  return {
    value, dismiss: () => select(undefined),
    view: panel && value ? <InspectorPanel key={scope + panel.index} panel={panel} inspect={inspect}
      preview={value.preview} close={() => select(undefined)} remember={remember} /> : null,
  };
}

type Description = Extract<CloudInspectionResult, { kind: "describe" }>;

function useDescription(inspect?: Inspect) {
  const [result, setResult] = useState<{ inspect: Inspect; data?: Description; failed: boolean }>();
  useEffect(() => {
    if (!inspect) return;
    let active = true;
    void inspect({ kind: "describe", details: true }).then(data => {
      if (active && data.kind === "describe") setResult({ inspect, data, failed: false });
    }).catch(() => { if (active) setResult({ inspect, failed: true }); });
    return () => { active = false; };
  }, [inspect]);
  return result?.inspect === inspect ? result : undefined;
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

export function InspectionMenu({ close, children, branch }: {
  close: () => void; children: ReactNode; branch: string;
}) {
  const controller = useContext(InspectionContext);
  const { data, failed } = useDescription(controller?.inspect) ?? {};
  if (!controller) return null;
  const repos = data?.repositories.length ? data.repositories : controller.preview ? [] : [controller.repository];
  const row = summaryRowClass + " " + summaryActionClass;
  return <div className="space-y-4 p-2 [&_section>button]:min-h-9 [&_section>button]:gap-3">
    {repos.length > 0 && <section>
      <SectionHeading>Changes</SectionHeading>
      {repos.map((fullName, index) => {
        const stats = controller.stats[index];
        const name = fullName.split("/").pop() || fullName;
        const ref = stats?.branch || data?.revisions?.[index]?.slice(0, 8) || (!index && !controller.preview ? branch : "");
        return <button type="button" key={fullName} title={fullName}
          className={row + (controller.selected === index ? " bg-white/10" : "")}
          onClick={() => { controller.show(index, fullName); close(); }}>
          <GitBranch className={summaryIconClass} /><span className="min-w-0 flex-1 truncate">{name}{ref && " · " + ref}</span>
          {stats && !stats.truncated && <Totals stats={stats} />}
        </button>;
      })}
    </section>}
    {failed && <p role="alert" className="px-2.5 py-1 text-[length:var(--lc-text-meta)] text-zinc-400">Could not load environment repositories.</p>}
    {data && data.repositories.length > 0 && !data.snapshotId &&
      <p className="px-2.5 text-xs text-zinc-400">Limited snapshot details. Update the Desktop host to apply settings to this chat.</p>}
    {children}
    <EnvironmentSummaryRow sessionId={controller.sessionId} close={close} pinned={data} failed={failed} pending={!data && !failed} hasRun={!controller.preview}>
      <CloudConnections key={controller.sessionId} data={data} inspect={controller.inspect} />
      {repos.length > 0 && <button type="button" className={row} onClick={() => { controller.show(null, "Desktop"); close(); }}>
        <Monitor className={summaryIconClass} />Desktop{controller.preview && <span className="truncate text-[length:var(--lc-text-meta)] text-zinc-400">Setup preview</span>}
      </button>}
    </EnvironmentSummaryRow>
  </div>;
}

function Totals({stats}: {stats: Stats}) {
  return <span className="flex shrink-0 gap-1 text-[length:var(--lc-text-meta)] tabular-nums"><span className="text-green-400">+{stats.additions}</span><span className="text-red-400">−{stats.deletions}</span></span>;
}

function InspectorPanel({panel, inspect, preview, close, remember}: {
  panel: Panel; inspect: Inspect; preview: boolean; close: () => void; remember: (index:number, result:Changes) => void;
}) {
  const [expanded, expand] = useState(false);
  const desktop = panel.index === null;
  const Icon = desktop ? Monitor : FileDiff;
  const title = desktop ? panel.name : "Changes";
  return <aside aria-label={title} className={"flex min-h-0 flex-col border-l border-white/10 bg-[var(--lc-color-background)] text-zinc-100 " +
    (expanded ? "fixed inset-0 z-50" : "w-[min(46vw,760px)] shrink-0 max-lg:fixed max-lg:inset-0 max-lg:z-40")}>
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-white/10 px-4">
      <Icon size={16}/><h2 className="flex-1 text-[15px]">{title}</h2>
      {preview && <span className="text-xs text-zinc-400">Isolated setup preview</span>}
      <button type="button" className="rounded-lg p-2 hover:bg-white/10" aria-label={expanded ? "Restore panel" : "Expand panel"} onClick={() => expand(!expanded)}>
        {expanded ? <Minimize2 size={15}/> : <Maximize2 size={15}/>}
      </button>
      <button type="button" className="rounded-lg p-2 hover:bg-white/10" aria-label={"Close " + title} onClick={close}><X size={16}/></button>
    </header>
    {panel.index === null ? <CloudDesktop inspect={inspect} terminal={panel.name === "Terminal"}/> :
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
    }).catch(reason => { if (active) fail(reason instanceof Error ? reason.message : "Review unavailable."); });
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
