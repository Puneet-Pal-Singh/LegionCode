import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { Cloud, FileDiff, GitBranch, Maximize2, Minimize2, Monitor, RefreshCw, X } from "lucide-react";
import type { AppServerClient } from "@legioncode/sdk";
import type { CloudInspection, CloudInspectionResult } from "@repo/platform-protocol";
import { SectionHeading, summaryActionClass, summaryRowClass } from "./SummaryRows.js";
import { CloudDesktop } from "./CloudDesktop.js";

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
    return client.inspectCheckout({ sessionId, runId, operation });
  }, [client, sessionId, runId]);
  const remember = useCallback((index: number, { additions, deletions, truncated, branch }: Changes) => {
    setResults(last => ({ scope, stats: { ...(last?.scope === scope ? last.stats : {}), [index]: { additions, deletions, truncated, branch } } }));
  }, [scope]);
  const value = useMemo<Controller | null>(() => client && repository ? {
    inspect, repository, preview: !runId, selected: panel?.index,
    stats: results?.scope === scope ? results.stats : {},
    show: (index, name) => select({ index, name, scope }),
  } : null, [client, inspect, repository, runId, panel, results, scope]);
  return {
    value,
    view: panel && value ? <InspectorPanel key={scope + panel.index} panel={panel} inspect={inspect}
      preview={value.preview} close={() => select(undefined)} remember={remember} /> : null,
  };
}

export function InspectionMenu({ close, settings, children, branch, environment }: {
  close: () => void; settings?: () => void; children: ReactNode; branch: string; environment: string;
}) {
  const controller = useContext(InspectionContext);
  const inspect = controller?.inspect;
  const [data, setData] = useState<Extract<CloudInspectionResult, { kind: "describe" }>>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    setData(undefined);
    setFailed(false);
    if (inspect) void inspect({ kind: "describe" }).then(result => {
      if (active && result.kind === "describe") setData(result);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [inspect]);
  if (!controller) return null;
  const repos = data?.repositories.length ? data.repositories : controller.preview ? [] : [controller.repository];
  const row = summaryRowClass + " " + summaryActionClass;
  return <div className="space-y-2.5">
    {repos.length > 0 && <section>
      <SectionHeading>Changes</SectionHeading>
      {repos.map((fullName, index) => {
        const stats = controller.stats[index];
        const name = fullName.split("/").pop() || fullName;
        const ref = stats?.branch || (!index && !controller.preview ? branch : "");
        return <button type="button" key={fullName} title={fullName}
          className={row + (controller.selected === index ? " bg-white/10" : "")}
          onClick={() => { controller.show(index, fullName); close(); }}>
          <GitBranch size={15} /><span className="min-w-0 flex-1 truncate">{name}{ref && " · " + ref}</span>
          {stats && !stats.truncated && <Totals stats={stats} />}
        </button>;
      })}
    </section>}
    {failed && <p role="alert" className="text-xs text-zinc-400">Could not load environment repositories.</p>}
    {children}
    <section>
      <SectionHeading>Environment</SectionHeading>
      <button type="button" className={row} onClick={settings} disabled={!settings}>
        <Cloud size={16} /><span className="truncate">{data?.name || (data?.repositories.length ? environment : "Default environment")}</span>
      </button>
      {repos.length > 0 && <button type="button" className={row} onClick={() => { controller.show(null, "Desktop"); close(); }}>
        <Monitor size={16} />Desktop{controller.preview && <span className="text-zinc-400">Setup preview</span>}
      </button>}
    </section>
  </div>;
}

function Totals({stats}: {stats: Stats}) {
  return <span className="flex gap-1 tabular-nums"><span className="text-green-400">+{stats.additions}</span><span className="text-red-400">−{stats.deletions}</span></span>;
}

function InspectorPanel({panel, inspect, preview, close, remember}: {
  panel: Panel; inspect: Inspect; preview: boolean; close: () => void; remember: (index:number, result:Changes) => void;
}) {
  const [expanded, expand] = useState(false);
  const desktop = panel.index === null;
  const Icon = desktop ? Monitor : FileDiff;
  const title = desktop ? "Desktop" : "Changes";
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
    {panel.index === null ? <CloudDesktop inspect={inspect}/> :
      <Review inspect={inspect} index={panel.index} name={panel.name} remember={remember}/>}
  </aside>;
}

function Review({inspect, index, name, remember}: {
  inspect: Inspect; index: number; name: string; remember: (index:number, result:Changes) => void;
}) {
  const [base, setBase] = useState<"start" | "head">("start");
  const [revision, refresh] = useState(0);
  const [result, show] = useState<Changes>();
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
  return <>
    <div className="flex flex-wrap items-center gap-2 px-4 py-3 text-sm">
      <span className="truncate" title={name}>{name}{result && " · " + result.branch}</span>
      <select aria-label="Compare working tree against" className="rounded-full bg-white/10 px-3 py-2" value={base}
        onChange={e => setBase(e.target.value === "start" ? "start" : "head")}>
        <option value="start">Since checkout</option><option value="head">Uncommitted</option>
      </select>
      <button type="button" aria-label="Refresh changes" className="rounded-full p-2 hover:bg-white/10" onClick={() => refresh(x => x+1)}><RefreshCw size={15}/></button>
      {result && !result.truncated && <Totals stats={result}/>}
    </div>
    {result?.truncated && <p role="status" className="px-4 text-sm text-amber-300">Showing part of this diff. Totals are unavailable.</p>}
    {result?.patch ? <pre className="min-h-0 flex-1 overflow-auto border-t border-white/10 py-2 font-mono text-xs leading-5">{result.patch.split("\n").map((line, i) =>
      <span key={i} className={"block min-h-5 w-max min-w-full px-4 " + (line.startsWith("+") ? "bg-green-500/10 text-green-300" : line.startsWith("-") ? "bg-red-500/10 text-red-300" : line.startsWith("@@") ? "text-sky-300" : "text-zinc-300")}>{line}</span>)}</pre> :
      <div role="status" className="m-auto flex max-w-sm flex-col items-center gap-3 p-6 text-center">
        <FileDiff size={52} strokeWidth={1.2} className="-rotate-12 text-zinc-500"/>
        <p>{error || (!result ? "Checking changes…" : result.truncated ? "Diff incomplete" : "No file changes yet")}</p>
        {result && !result.truncated && <p className="text-sm text-zinc-400">Changes in this repository will appear here.</p>}
      </div>}
  </>;
}
