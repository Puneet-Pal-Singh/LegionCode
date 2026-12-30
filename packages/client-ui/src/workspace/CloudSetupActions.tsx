import { useEffect, useState } from "react";
import { Check, ChevronRight, LoaderCircle, Settings, X } from "lucide-react";
import type { CloudEnvironmentCatalog, CloudEnvironmentDefinition } from "@repo/platform-protocol";
import { EnvironmentScripts } from "./EnvironmentScript.js";
import { setupSuggestion, type SetupMessage } from "./cloudEnvironmentSetup.js";
import { PRIMARY_BUTTON as primary, SECONDARY_BUTTON as secondary } from "../actionStyles.js";

type Entry = CloudEnvironmentCatalog["environments"][number];

export function CloudSetupActions({ entry, messages, edit, disabled, publish, retry, operation, dirty, failed, panelOpen, publishingSince }: {
  publishingSince?: number;
  panelOpen?: boolean;
  entry: Entry;
  messages?: readonly SetupMessage[];
  disabled?: boolean;
  operation?: string;
  dirty?: boolean;
  failed?: boolean;
  publish: () => void;
  retry?: () => void;
  edit: (draft: CloudEnvironmentDefinition) => void;
}) {
  const [review, setReview] = useState<{ key: string; draft: CloudEnvironmentDefinition }>();
  const [skipped, setSkipped] = useState<string>();
  const suggestion = setupSuggestion(messages, entry.draft);
  const changed = suggestion && (suggestion.description || suggestion.installScript !== entry.draft.installScript ||
    suggestion.startInstructions !== entry.draft.startInstructions);
  const key = JSON.stringify([entry.draft, suggestion]);
  const attention = !operation && !dirty && changed && key !== skipped;
  const published = !failed && !dirty && isPublished(entry);
  return <div className="mb-2 flex justify-center text-sm">
    {review?.key === key && attention ? <section className="ui-surface-popover min-w-0 w-full space-y-4 rounded-2xl p-4">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-base font-medium">Configure setup instructions</h3>
        <button type="button" className="p-1 text-zinc-400 hover:text-white" aria-label="Close review" onClick={() => setReview(undefined)}><X size={16}/></button>
      </div>
      <EnvironmentScripts embedded draft={review.draft} change={draft => setReview({ key, draft })}/>
      <div className="flex justify-end gap-2">
        <button type="button" className={secondary} onClick={() => { setSkipped(key); setReview(undefined); }}>Skip</button>
        <button type="button" className={primary} disabled={disabled} onClick={() => { edit(review.draft); setReview(undefined); }}>Finish review</button>
      </div>
    </section> : <div className="inline-flex flex-wrap items-center justify-center gap-1 rounded-full border border-white/10 bg-[var(--lc-color-surface-elevated)] px-2 py-1 text-zinc-300">
        {!panelOpen && <><button type="button" className="inline-flex items-center gap-1 px-2 py-1 hover:text-white" onClick={() => edit(entry.draft)}>
          <Settings size={15}/>Edit environment
        </button>
        <span aria-hidden>·</span></>}
        {attention ? <button type="button" className="px-2 py-1 hover:text-white" onClick={() => setReview({ key, draft: { ...entry.draft, ...suggestion } })}>
          Needs attention <span className="text-indigo-300">1</span>
        </button> : publishingSince !== undefined ? <Publishing since={publishingSince}/> :
        operation ? <button type="button" disabled className="inline-flex items-center gap-1.5 px-2 py-1 text-zinc-400"
          title="Setup will publish privately after verification">
          <LoaderCircle aria-hidden size={14} className="animate-spin"/>
          <span role="status">{operation === "publish" ? "Publishing…" : "Save and publish"}
            <span className="sr-only"> · {phaseLabel(operation)}</span>
          </span>
        </button> : published ? <span role="status" className="inline-flex items-center gap-2 px-2 py-1"><Check size={15} className="text-emerald-400"/>Environment published</span>
          : <button type="button" disabled={disabled} className="inline-flex items-center gap-1 px-2 py-1 hover:text-white disabled:opacity-50"
            onClick={retry ?? publish}>{retry ? "Retry setup and publish" : failed || entry.prepared ? "Rebuild and publish" : "Save and publish"} <ChevronRight size={14}/></button>}
    </div>}
  </div>;
}

export function isPublished(entry?: Entry) {
  return !entry?.prepared && entry?.snapshot && JSON.stringify(entry.draft) === JSON.stringify(entry.published);
}

export function SetupPanelStatus({ entry, dirty, failed, publishingSince, busy }: {
  entry?: Entry; dirty: boolean; failed: boolean; publishingSince?: number; busy: boolean;
}) {
  if (publishingSince !== undefined) return <><Elapsed since={publishingSince}/> elapsed</>;
  if (busy) return null;
  if (dirty) return "Unsaved changes";
  if (failed) return "Not published";
  if (!isPublished(entry)) return "Draft saved";
  return <span role="status" className="inline-flex items-center gap-2">
    <Check size={15} className="text-emerald-400"/>Published
  </span>;
}

function Publishing({ since }: { since: number }) {
  return <span tabIndex={0} aria-description="Publishing can take several minutes"
    className="group/publication relative inline-flex items-center gap-2 rounded-full px-2 py-1">
    <LoaderCircle aria-hidden size={14} className="animate-spin"/>
    <span role="status">Publishing</span>
    <Elapsed since={since}/>
    <span aria-hidden className="ui-surface-popover pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 hidden w-max max-w-[85vw] -translate-x-1/2 rounded-full px-3 py-1.5 text-center text-xs font-medium group-hover/publication:block group-focus/publication:block">
      Publishing can take several minutes
    </span>
  </span>;
}

function phaseLabel(operation?: string) {
  return operation === "inspect" ? "Inspecting repositories…" : operation === "setup" ? "Creating setup chat…" :
    operation === "build" ? "Building and verifying in a fresh sandbox…" :
    operation === "publish" ? "Checking revisions and publishing…" : "Saving…";
}

// Both surfaces count from the initiating save, including a panel opened mid-build.
function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let id: number;
    const tick = () => {
      const current = Date.now();
      setNow(current);
      id = window.setTimeout(tick, 1000 - (current - since) % 1000);
    };
    tick();
    return () => window.clearTimeout(id);
  }, [since]);
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  const time = [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, "0")).join(":");
  return <span role="timer" className="tabular-nums">{time}</span>;
}

export function SetupProgress({ operation }: { operation?: string }) {
  const [start] = useState(Date.now);
  return <div className="flex w-full items-center gap-2 text-zinc-300">
    <LoaderCircle size={16} className="animate-spin" />
    <span role="status">{phaseLabel(operation)}</span>
    <span className="ml-auto"><Elapsed since={start}/></span>
  </div>;
}
