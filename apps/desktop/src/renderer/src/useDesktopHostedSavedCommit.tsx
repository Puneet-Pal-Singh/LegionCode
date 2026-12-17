import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  HostedSavedCommitRequestSchema,
  type HostedSavedCommitRequest,
  type HostedSavedCommitResult,
  type HostedSavedCommitTarget,
} from "@legioncode/app-server/protocol";
import type { TurnDiffPayload } from "@repo/platform-protocol";
import type { DesktopHostedReviewTurn } from "./DesktopHostedConversation";

type CommitAuthority = NonNullable<DesktopHostedReviewTurn["savedCommit"]>;
type Selection = { readonly authority: CommitAuthority; readonly diff: TurnDiffPayload };
type CommitTarget = Extract<HostedSavedCommitTarget, { state: "available" }>;
type ApprovalFields = Pick<HostedSavedCommitRequest, "message" | "authorName" | "authorEmail">;
type Confirmed = Readonly<HostedSavedCommitRequest>;
type FormState = {
  readonly selection: Selection;
  readonly target: CommitTarget;
  readonly fields: ApprovalFields;
  readonly confirmed?: Confirmed;
  readonly action?: "commit" | "lookup";
  readonly result?: HostedSavedCommitResult;
};

const EMPTY_FIELDS = { message: "", authorName: "", authorEmail: "" };
const primaryButton = "rounded-md bg-zinc-100 px-3 py-1.5 text-sm font-medium text-zinc-950 hover:bg-white disabled:opacity-50";
const secondaryButton = "rounded-md border border-zinc-700 px-3 py-1.5 text-sm hover:border-zinc-500 disabled:opacity-50";

/** Keep one confirmed intent with this exact in-view artifact. Every action
 * after its initial dispatch is a read of that intent's original result. */
export function useDesktopHostedSavedCommit(authority: CommitAuthority | undefined, diff: TurnDiffPayload | null) {
  const selection = useMemo(() => authority && diff?.files.length ? { authority, diff } : null, [authority, diff]);
  const current = useRef<Selection | null>(null);
  useLayoutEffect(() => {
    current.current = selection;
    return () => { if (current.current === selection) current.current = null; };
  }, [selection]);
  const [targetRead, setTargetRead] = useState<{ selection: Selection; target: CommitTarget } | null>(null);
  const [draft, setDraft] = useState<FormState | null>(null);
  const pending = useRef<{ selection: Selection } | null>(null);
  useEffect(() => {
    if (!selection) return;
    let listening = true;
    void selection.authority.target(selection.diff).then((target) => {
      if (listening && current.current === selection && target.state === "available")
        setTargetRead({ selection, target });
    }).catch(() => { /* Older hosts and unavailable checkouts expose no action. */ });
    return () => { listening = false; };
  }, [selection]);

  const target = targetRead?.selection === selection ? targetRead.target : null;
  if (!selection || !target) return null;
  const form = draft?.selection === selection ? draft : null;
  if (!form) {
    return <div className="flex justify-end border-b border-zinc-800 px-3 py-2">
      <button type="button" className={secondaryButton} onClick={() => {
        if (current.current === selection)
          setDraft({ selection, target, fields: EMPTY_FIELDS });
      }}>{target.commitAvailable ? "Commit saved changes" : "Check saved commit"}</button>
    </div>;
  }

  const request = HostedSavedCommitRequestSchema.safeParse({
    sessionId: target.sessionId,
    turnId: target.turnId,
    artifactId: target.artifactId,
    artifactSha256: target.artifactSha256,
    ...form.fields,
  });
  const terminal = form.result?.state === "committed" || form.result?.state === "unchanged" ||
    form.result?.state === "closed_before_ref";
  const execute = (action: "commit" | "lookup") => {
    if (current.current !== selection || pending.current?.selection === selection || terminal ||
        (action === "commit" && (!target.commitAvailable || form.confirmed))) return;
    const confirmed = form.confirmed ?? (request.success ? Object.freeze(request.data) : undefined);
    if (!confirmed) return;
    const requestOwner = { selection };
    pending.current = requestOwner;
    setDraft({ ...form, confirmed, action, result: undefined });
    const operation = action === "commit"
      ? selection.authority.commit(confirmed) : selection.authority.lookup(confirmed);
    void operation.then((result) => {
      if (result.state === "committed" && result.branch !== target.branch)
        throw new Error("The commit result belongs to another branch.");
      deliver(result);
    }).catch(() => deliver({ state: action === "commit" ? "reconciliation_required" : "unavailable" }))
      .finally(() => { if (pending.current === requestOwner) pending.current = null; });
    function deliver(result: HostedSavedCommitResult) {
      if (current.current === selection && pending.current === requestOwner)
        setDraft({ ...form, confirmed, result });
    }
  };
  const updateField = (name: keyof ApprovalFields, value: string) => {
    if (form.confirmed || current.current !== selection || pending.current?.selection === selection) return;
    setDraft({ ...form, fields: { ...form.fields, [name]: value } });
  };

  return <form aria-label="Cloud saved commit" onSubmit={(event) => event.preventDefault()}
    className="max-h-[55%] shrink-0 space-y-2 overflow-y-auto border-b border-zinc-800 p-3 text-sm">
    <p className="break-all text-zinc-400">Branch <code>{target.branch}</code></p>
    <label className="block">Commit message
      <input className="ui-input mt-1 w-full px-2 py-1.5" maxLength={1024}
        readOnly={Boolean(form.confirmed)} value={form.fields.message}
        onChange={(event) => updateField("message", event.target.value)} />
    </label>
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
      <label>Author name
        <input className="ui-input mt-1 w-full px-2 py-1.5" maxLength={512}
          readOnly={Boolean(form.confirmed)} value={form.fields.authorName}
          onChange={(event) => updateField("authorName", event.target.value)} />
      </label>
      <label>Author email
        <input className="ui-input mt-1 w-full px-2 py-1.5" maxLength={512} type="email"
          readOnly={Boolean(form.confirmed)} value={form.fields.authorEmail}
          onChange={(event) => updateField("authorEmail", event.target.value)} />
      </label>
    </div>
    {form.action ? <p role="status">{form.action === "commit" ? "Committing saved changes…" : "Checking commit result…"}</p> : null}
    {form.result ? <SavedCommitResult result={form.result} /> : null}
    {!terminal && !form.action ? <div className="flex flex-wrap justify-end gap-2">
      <button type="button" disabled={!request.success} className={secondaryButton}
        onClick={() => execute("lookup")}>Check commit result</button>
      {target.commitAvailable && !form.confirmed ? <button type="button"
        disabled={!request.success} className={primaryButton} onClick={() => execute("commit")}>Commit</button> : null}
    </div> : null}
    {!form.confirmed ? <button type="button" className="text-zinc-400 hover:text-zinc-100"
      onClick={() => { if (current.current === selection && pending.current?.selection !== selection) setDraft(null); }}>
      Cancel
    </button> : null}
  </form>;
}

function SavedCommitResult({ result }: { readonly result: HostedSavedCommitResult }) {
  switch (result.state) {
    case "committed":
      return <p role="status" className="break-all">Commit <code className="select-all">{result.commitSha}</code></p>;
    case "unchanged":
      return <p role="status">The branch did not change.</p>;
    case "closed_before_ref":
      return <p role="status">The branch update did not start.</p>;
    case "pending":
      return <p role="status">The commit result is pending.</p>;
    case "reconciliation_required":
      return <p role="status">The commit result could not be confirmed.</p>;
    case "unavailable":
      return <p role="status">No verified result is available.</p>;
  }
}
