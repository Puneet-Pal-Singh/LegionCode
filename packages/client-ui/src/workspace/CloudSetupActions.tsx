import { useEffect, useState } from "react";
import { Check, ChevronRight, LoaderCircle, Settings, X } from "lucide-react";
import type { CloudEnvironmentCatalog, CloudEnvironmentDefinition } from "@repo/platform-protocol";
import { EnvironmentScripts } from "./EnvironmentScript.js";
import { setupSuggestion, type SetupMessage } from "./cloudEnvironmentSetup.js";
import { PRIMARY_BUTTON as primary, SECONDARY_BUTTON as secondary } from "../actionStyles.js";

type Entry = CloudEnvironmentCatalog["environments"][number];

export function CloudSetupActions({ entry, messages, edit, disabled, publish, retry, operation, dirty, panelOpen }: {
  panelOpen?: boolean;
  entry: Entry;
  messages?: readonly SetupMessage[];
  disabled?: boolean;
  operation?: string;
  dirty?: boolean;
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
  const published = !dirty && entry.snapshot && JSON.stringify(entry.draft) === JSON.stringify(entry.published);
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
        </button> : operation ? <button type="button" disabled className="inline-flex items-center gap-1.5 px-2 py-1 text-zinc-400"
          title="Setup will publish privately after verification">
          <LoaderCircle aria-hidden size={14} className="animate-spin"/>
          <span role="status">{operation === "publish" ? "Publishing…" : "Save and publish"}
            <span className="sr-only"> · {phaseLabel(operation)}</span>
          </span>
        </button> : published ? <span role="status" className="inline-flex items-center gap-1 px-2"><Check size={15} className="text-emerald-400"/>Published</span>
          : <button type="button" disabled={disabled} className="inline-flex items-center gap-1 px-2 py-1 hover:text-white disabled:opacity-50"
            onClick={retry ?? publish}>{retry ? "Retry setup and publish" : "Save and publish"} <ChevronRight size={14}/></button>}
    </div>}
  </div>;
}

function phaseLabel(operation?: string) {
  return operation === "inspect" ? "Inspecting repositories…" : operation === "setup" ? "Creating setup chat…" :
    operation === "build" ? "Building and verifying in a fresh sandbox…" :
    operation === "publish" ? "Checking revisions and publishing…" : "Saving…";
}

export function SetupProgress({ operation }: { operation?: string }) {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const start = Date.now();
    const id = window.setInterval(() => setElapsed(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => window.clearInterval(id);
  }, []);
  const time = [Math.floor(elapsed / 60), elapsed % 60].map(n => String(n).padStart(2, "0")).join(":");
  return <div className="flex w-full items-center gap-2 text-zinc-300">
    <LoaderCircle size={16} className="animate-spin" />
    <span role="status">{phaseLabel(operation)}</span>
    <span className="ml-auto tabular-nums">{time}</span>
  </div>;
}
