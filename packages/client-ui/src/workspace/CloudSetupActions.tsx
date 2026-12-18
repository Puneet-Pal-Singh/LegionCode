import { useEffect, useState } from "react";
import { Check, LoaderCircle, Settings } from "lucide-react";
import type { CloudEnvironmentCatalog, CloudEnvironmentDefinition } from "@repo/platform-protocol";
import { setupSuggestion, type SetupMessage } from "./cloudEnvironmentSetup.js";
import { primary, secondary } from "./CloudEnvironmentEditor.js";

type Entry = CloudEnvironmentCatalog["environments"][number];

export function CloudSetupActions({ entry, messages, edit, disabled }: {
  entry: Entry;
  messages?: readonly SetupMessage[];
  disabled?: boolean;
  edit: (draft: CloudEnvironmentDefinition) => void;
}) {
  const [review, setReview] = useState(true);
  const [skipped, setSkipped] = useState<string>();
  const suggestion = setupSuggestion(messages, entry.draft);
  const proposed = { ...entry.draft, ...suggestion };
  const changed = suggestion && (suggestion.description || suggestion.installScript !== entry.draft.installScript ||
    suggestion.startInstructions !== entry.draft.startInstructions);
  const key = JSON.stringify(suggestion);
  const attention = changed && key !== skipped;
  const published = entry.snapshot && JSON.stringify(entry.draft) === JSON.stringify(entry.published);
  return <div className="mb-2 flex justify-center text-sm">
    {review && attention ? <section className="w-full max-w-xl space-y-3 rounded-2xl border border-white/10 bg-zinc-900 p-4">
      <h3 className="font-semibold">Configure setup instructions</h3>
      <p className="text-zinc-400">Check the proposed commands. Finish review opens the editor with unsaved changes.</p>
      {suggestion?.description && <p>{suggestion.description}</p>}
      {([["Install script", proposed.installScript], ["Startup instructions", proposed.startInstructions]] as const).map(([label, text]) =>
        <details key={label} className="rounded-xl bg-black/25 p-3">
          <summary className="cursor-pointer">{label}</summary>
          <pre className="mt-2 max-h-44 overflow-auto whitespace-pre-wrap break-words text-xs">{text || "Empty"}</pre>
        </details>)}
      <div className="flex justify-end gap-2">
        <button type="button" className={secondary} onClick={() => { setSkipped(key); setReview(false); }}>Skip</button>
        <button type="button" className={primary} disabled={disabled} onClick={() => { setReview(false); edit(proposed); }}>Finish review</button>
      </div>
    </section> : <button type="button" disabled={disabled} className={secondary + " inline-flex items-center gap-2 border border-white/10"}
      onClick={() => attention ? setReview(true) : edit(entry.draft)}>
      {attention ? "Needs attention 1" : <>
        {entry.prepared ? "Ready to publish · " : published ? <><Check size={15} className="text-emerald-400" />Environment published · </> : <Settings size={15} />}
        Edit environment
      </>}
    </button>}
  </div>;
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
    <span role="status">{operation === "setup" ? "Preparing a clean setup chat…" : operation === "build" ? "Building and verifying in a fresh sandbox…" : operation === "publish" ? "Checking revisions and publishing…" : "Saving…"}</span>
    <span className="ml-auto tabular-nums">{time}</span>
  </div>;
}
