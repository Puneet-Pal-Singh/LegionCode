import { useEffect, useState } from "react";
import { GitPullRequestDraft } from "lucide-react";
import { cloudReviewDigest, type CloudInspectionResult } from "@repo/platform-protocol";
import { EnvironmentDialog } from "./EnvironmentDialog.js";
import type { Inspect } from "./CloudInspection.js";

type Changes = Extract<CloudInspectionResult, { kind: "changes" }>;
type Draft = Extract<CloudInspectionResult, { kind: "review" }>["draft"];
const field = "mt-1 w-full rounded-xl border border-white/10 bg-black/20 p-3 focus:border-blue-400";

export function PrivateReview({ inspect, index, changes, showingSaved, onShowSaved }: {
  inspect: Inspect; index: number; changes?: Changes;
  showingSaved: boolean;
  onShowSaved: (changes?: Changes) => void;
}) {
  const [draft, setDraft] = useState<Draft>();
  const [open, show] = useState(false);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let active = true;
    setError("");
    void inspect({ kind: "review", index }).then(result => {
      if (active && result.kind === "review") setDraft(result.draft);
    }).catch(() => { if (active) setError("Private drafts unavailable. Check connection and app version."); });
    return () => { active = false; };
  }, [inspect, index, attempt]);

  async function save() {
    if (saving || !changes?.patch || changes.truncated || draft !== null) return;
    setSaving(true);
    setError("");
    try {
      const digest = await cloudReviewDigest(changes);
      const result = await inspect({ kind: "review", index, create: { title, body, digest } });
      if (result.kind !== "review" || !result.draft) throw new Error("Could not confirm the draft.");
      setDraft(result.draft);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save the draft.");
    } finally {
      setSaving(false);
    }
  }

  if (draft === undefined) return error ? <div className="px-4 py-2 text-xs text-zinc-400">
    {error} <button type="button" className="underline" onClick={() => retry(attempt + 1)}>Retry</button>
  </div> : null;
  if (!draft && !open && (!changes?.patch || changes.truncated)) return null;
  return <div className="flex items-center gap-3 border-b border-white/10 px-4 py-2 text-xs">
    <GitPullRequestDraft size={16} />
    <span className="flex-1 truncate">{draft?.title ?? "Private to this chat"}</span>
    {draft && <button type="button" className="hover:underline" aria-pressed={showingSaved}
      onClick={() => onShowSaved(showingSaved ? undefined : draft.changes)}>
      {showingSaved ? "Back to checkout" : "Show saved diff"}
    </button>}
    <button type="button" className="rounded-full bg-white/10 px-3 py-2 hover:bg-white/20"
      onClick={() => show(true)}>{draft ? "View private draft" : "Draft PR"}</button>
    {open && <EnvironmentDialog title={draft ? "Private PR draft" : "Draft a private PR"} width={800}
      close={() => { if (!saving) show(false); }} action={saving ? "Saving…" : "Save private draft"}
      disabled={saving || !title.trim() || !body.trim() || !changes?.patch || changes.truncated}
      save={draft ? undefined : () => void save()}>
      <div className="space-y-4">
        <p className="text-zinc-400">Only you can see this snapshot in LegionCode. Nothing is pushed or submitted to GitHub.</p>
        {draft ? <>
          <h3 className="break-words text-lg font-medium">{draft.title}</h3>
          <p className="whitespace-pre-wrap break-words">{draft.body}</p>
          <p className="break-all text-xs text-zinc-400">{draft.changes.branch} · {draft.changes.base.slice(0, 8)} · +{draft.changes.additions} −{draft.changes.deletions}</p>
          <pre className="overflow-auto rounded-lg bg-black/40 p-3 text-xs">{draft.changes.patch}</pre>
        </> : <>
          <label className="block">Title<input className={field} value={title} maxLength={140} disabled={saving}
            onChange={event => setTitle(event.target.value)} /></label>
          <label className="block">Description<textarea className={field} value={body} rows={5} maxLength={6000}
            placeholder="What changed and how you verified it" disabled={saving} onChange={event => setBody(event.target.value)} /></label>
          <p className="text-zinc-400">Review the full diff for sensitive data before saving. One snapshot per repository per run.</p>
          <pre className="max-h-48 overflow-auto rounded-lg bg-black/40 p-3 text-xs">{changes?.patch}</pre>
          {error && <p role="alert" className="text-rose-300">{error}</p>}
        </>}
      </div>
    </EnvironmentDialog>}
  </div>;
}
