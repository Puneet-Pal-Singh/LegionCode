import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  HostedRecoveredSavedPublicationRequestSchema,
  HostedSavedCommitRequestSchema,
  HostedSavedDraftBodySchema,
  HostedSavedPublicationRequestSchema,
  type HostedSavedCommitRecoveryRequest,
  type HostedSavedCommitRecoveryResult,
  type HostedSavedPublicationRequest,
  type HostedSavedPublicationResult,
  type HostedSavedCommitRequest,
  type HostedSavedCommitResult,
  type HostedSavedCommitTarget,
} from "@legioncode/app-server/protocol";
import type { TurnDiffPayload } from "@repo/platform-protocol";
import { isHostedSavedCommitAuthorRejection, type DesktopHostedReviewTurn } from "./DesktopHostedConversation";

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
  readonly authorRejected?: true;
};

const EMPTY_FIELDS = { message: "", authorName: "", authorEmail: "" };
const primaryButton = "rounded-md bg-zinc-100 px-3 py-1.5 text-sm font-medium text-zinc-950 hover:bg-white disabled:opacity-50";
const secondaryButton = "rounded-md border border-zinc-700 px-3 py-1.5 text-sm hover:border-zinc-500 disabled:opacity-50";

function savedCommitIdentity({ sessionId, turnId, artifactId, artifactSha256 }: HostedSavedCommitRecoveryRequest): HostedSavedCommitRecoveryRequest {
  return { sessionId, turnId, artifactId, artifactSha256 };
}

/** Once a write is dispatched or a pending original is observed, only its
 * exact result can be looked up for this reviewed artifact. */
export function useDesktopHostedSavedCommit(authority: CommitAuthority | undefined, diff: TurnDiffPayload | null) {
  const selection = useMemo(() => authority && diff?.files.length ? { authority, diff } : null, [authority, diff]);
  const current = useRef<Selection | null>(null);
  useLayoutEffect(() => {
    current.current = selection;
    return () => { if (current.current === selection) current.current = null; };
  }, [selection]);
  const [targetRead, setTargetRead] = useState<{ selection: Selection; target: CommitTarget } | null>(null);
  const [draft, setDraft] = useState<FormState | null>(null);
  const [recovery, setRecovery] = useState<{
    selection: Selection;
    result?: HostedSavedCommitRecoveryResult;
  } | null>(null);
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
  const originalIntent = selection.authority.readConfirmedIntent(target);
  const form: FormState | null = draft?.selection === selection ? draft : originalIntent
    ? { selection, target, fields: originalIntent, confirmed: originalIntent } : null;
  const currentRecovery = !originalIntent && recovery?.selection === selection ? recovery : null;
  const recovered = currentRecovery?.result;
  if (recovered?.state === "committed") {
    const publication = selection.authority.publication;
    return <section aria-label="Cloud saved commit"
      className="max-h-[55%] shrink-0 space-y-2 overflow-y-auto border-b border-zinc-800 p-3 text-sm">
      <SavedCommitResult result={recovered} />
      {target.publicationBase ? <p className="break-all text-zinc-400">
        GitHub base <code>{target.publicationBase.owner}/{target.publicationBase.repository} · {target.publicationBase.branch}</code>
      </p> : null}
      {publication?.runRecovered && target.publicationBase?.sha.length === 40 && recovered.commitSha.length === 40
        ? <SavedDraftPublication key={`${target.artifactId}:${recovered.commitSha}`} authority={publication}
            canPublish={selection.authority.canCommit} commit={savedCommitIdentity(target)} commitSha={recovered.commitSha}
            base={target.publicationBase} />
        : null}
    </section>;
  }
  if (!form) {
    const recover = selection.authority.recover;
    const recovering = Boolean(currentRecovery && !recovered);
    const recoverCommit = () => {
      if (!recover || current.current !== selection || pending.current?.selection === selection) return;
      const requestOwner = { selection };
      pending.current = requestOwner;
      setRecovery({ selection });
      const deliver = (result: HostedSavedCommitRecoveryResult) => {
        if (current.current === selection && pending.current === requestOwner && !selection.authority.readConfirmedIntent(target))
          setRecovery({ selection, result });
      };
      void recover(target).then((result) => {
        deliver(result.state === "committed" && result.branch !== target.branch ? { state: "unavailable" } : result);
      }).catch(() => deliver({ state: "unavailable" }))
        .finally(() => { if (pending.current === requestOwner) pending.current = null; });
    };
    return <div className="flex flex-wrap items-center justify-end gap-2 border-b border-zinc-800 px-3 py-2">
      {recovering ? <p role="status">Checking saved commit…</p> : null}
      {recovered ? <SavedCommitResult result={recovered} /> : null}
      {recover && !recovering ? <button type="button" className={secondaryButton} onClick={recoverCommit}>
        Recover saved commit
      </button> : null}
      <button type="button" className={secondaryButton} onClick={() => {
        if (current.current === selection && pending.current?.selection !== selection)
          setDraft({ selection, target, fields: EMPTY_FIELDS });
      }} disabled={recovering}>{target.commitAvailable ? "Commit saved changes" : "Enter original commit details"}</button>
    </div>;
  }

  const request = HostedSavedCommitRequestSchema.safeParse({
    sessionId: target.sessionId,
    turnId: target.turnId,
    artifactId: target.artifactId,
    artifactSha256: target.artifactSha256,
    ...form.fields,
  });
  const approvedCommit = form.confirmed ?? (request.success ? request.data : undefined);
  const terminal = form.result?.state === "committed" || form.result?.state === "unchanged" ||
    form.result?.state === "closed_before_ref";
  const fieldsLocked = Boolean(form.confirmed || form.action || terminal);
  const execute = (action: "commit" | "lookup") => {
    if (current.current !== selection || pending.current?.selection === selection || terminal ||
        (action === "commit" && (!target.commitAvailable || form.confirmed || !selection.authority.canCommit()))) return;
    const original = form.confirmed ?? (request.success ? Object.freeze(request.data) : undefined);
    if (!original) return;
    const confirmed = action === "commit" ? original : form.confirmed;
    const requestOwner = { selection };
    pending.current = requestOwner;
    setDraft({ ...form, confirmed, action, result: undefined, authorRejected: undefined });
    const operation = action === "commit"
      ? selection.authority.commit(original) : selection.authority.lookup(original);
    void operation.then((result) => {
      if (result.state === "committed" && result.branch !== target.branch)
        throw new Error("The commit result belongs to another branch.");
      deliver(result);
    }).catch((error: unknown) => {
      if (action === "commit" && isHostedSavedCommitAuthorRejection(error)) {
        if (current.current === selection && pending.current === requestOwner)
          setDraft({ ...form, result: undefined, authorRejected: true });
        return;
      }
      deliver({ state: action === "commit" ? "reconciliation_required" : "unavailable" });
    })
      .finally(() => { if (pending.current === requestOwner) pending.current = null; });
    function deliver(result: HostedSavedCommitResult) {
      if (!selection || !form || !target || current.current !== selection || pending.current !== requestOwner) return;
      const originalPending = result.state === "pending" || result.state === "reconciliation_required";
      // A reopened panel can look up a write concurrently with a definitive
      // author rejection. Use the conversation's current intent after the read.
      const retained = action === "lookup" ? selection.authority.readConfirmedIntent(target) : confirmed;
      setDraft({ ...form, confirmed: originalPending ? original : retained, result, authorRejected: undefined });
    }
  };
  const updateField = (name: keyof ApprovalFields, value: string) => {
    if (fieldsLocked || current.current !== selection || pending.current?.selection === selection) return;
    setDraft({ ...form, fields: { ...form.fields, [name]: value }, result: undefined, authorRejected: undefined });
  };

  return <form aria-label="Cloud saved commit" onSubmit={(event) => event.preventDefault()}
    className="max-h-[55%] shrink-0 space-y-2 overflow-y-auto border-b border-zinc-800 p-3 text-sm">
    <p className="break-all text-zinc-400">Branch <code>{target.branch}</code></p>
    {target.publicationBase ? <p className="break-all text-zinc-400">
      GitHub base <code>{target.publicationBase.owner}/{target.publicationBase.repository} · {target.publicationBase.branch}</code>
    </p> : null}
    <label className="block">Commit message
      <input className="ui-input mt-1 w-full px-2 py-1.5" maxLength={1024}
        readOnly={fieldsLocked} value={form.fields.message}
        onChange={(event) => updateField("message", event.target.value)} />
    </label>
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
      <label>Author name
        <input className="ui-input mt-1 w-full px-2 py-1.5" maxLength={512}
          readOnly={fieldsLocked} value={form.fields.authorName}
          onChange={(event) => updateField("authorName", event.target.value)} />
      </label>
      <label>Author email
        <input className="ui-input mt-1 w-full px-2 py-1.5" maxLength={512} type="email"
          readOnly={fieldsLocked} value={form.fields.authorEmail}
          onChange={(event) => updateField("authorEmail", event.target.value)} />
      </label>
    </div>
    {form.action ? <p role="status">{form.action === "commit" ? "Committing saved changes…" : "Checking commit result…"}</p> : null}
    {form.authorRejected ? <p role="alert">Confirm the commit author name and email.</p> : null}
    {form.result ? <SavedCommitResult result={form.result} /> : null}
    {form.result?.state === "committed" && target.publicationBase?.sha.length === 40 &&
      form.result.commitSha.length === 40 && approvedCommit && selection.authority.publication?.run ?
      <SavedDraftPublication key={`${target.artifactId}:${form.result.commitSha}`} authority={selection.authority.publication}
        canPublish={selection.authority.canCommit} commit={approvedCommit} commitSha={form.result.commitSha}
        base={target.publicationBase} /> : null}
    {!terminal && !form.action ? <div className="flex flex-wrap justify-end gap-2">
      <button type="button" disabled={!request.success} className={secondaryButton}
        onClick={() => execute("lookup")}>Check commit result</button>
      {target.commitAvailable && !form.confirmed ? <button type="button"
        disabled={!request.success || !selection.authority.canCommit()}
        className={primaryButton} onClick={() => execute("commit")}>Commit</button> : null}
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

function SavedDraftPublication({ authority, canPublish, commit, commitSha, base }: {
  readonly authority: NonNullable<CommitAuthority["publication"]>;
  readonly canPublish: () => boolean;
  readonly commit: HostedSavedCommitRequest | HostedSavedCommitRecoveryRequest;
  readonly commitSha: string;
  readonly base: NonNullable<CommitTarget["publicationBase"]>;
}) {
  const original = authority.readIntent(commit);
  const [draft, setDraft] = useState(() => ({ title: "message" in commit ? commit.message.slice(0, 256).trim() : "", body: "" }));
  const [currentRun, setCurrentRun] = useState<{ authority: typeof authority; action: HostedSavedPublicationRequest["action"] }>();
  const [receipt, setReceipt] = useState<{ authority: typeof authority; result: HostedSavedPublicationResult }>();
  const action = currentRun?.authority === authority ? currentRun.action : null;
  const result = receipt?.authority === authority ? receipt.result : undefined;
  const pending = useRef<object | null>(null);
  useLayoutEffect(() => () => { pending.current = null; }, [authority]);
  const details = original?.draft ?? draft;
  const { run: runLegacy, runRecovered } = authority;
  const prepare = (action: HostedSavedPublicationRequest["action"]) => {
    if ("message" in commit) {
      if (!runLegacy) return null;
      const request = HostedSavedPublicationRequestSchema.safeParse({ ...commit, commitSha, base, draft: details, action });
      return request.success ? () => runLegacy(request.data) : null;
    }
    if (!runRecovered) return null;
    const request = HostedRecoveredSavedPublicationRequestSchema.safeParse({
      ...savedCommitIdentity(commit), commitSha, base, action, ...(action === "lookup" ? {} : { draft: details }),
    });
    return request.success ? () => runRecovered(request.data) : null;
  };
  const canLookup = Boolean(prepare("lookup"));
  const canWrite = Boolean(prepare("publish"));
  const canCompleteDraft = result?.state === "pushed" && result.canCreateDraft;
  const run = (next: HostedSavedPublicationRequest["action"]) => {
    if (pending.current || (next !== "lookup" && !canPublish()) ||
      (next === "publish" && (original || canCompleteDraft)) || (next === "complete_draft" && !canCompleteDraft)) return;
    const dispatch = prepare(next);
    if (!dispatch) return;
    const attempt = {};
    pending.current = attempt;
    setCurrentRun({ authority, action: next });
    setReceipt(undefined);
    void dispatch().then((result) => {
      if ((result.state === "published" || result.state === "pushed") && result.commitSha !== commitSha)
        throw new Error("The draft result belongs to another commit.");
      if (pending.current === attempt) setReceipt({ authority, result });
    }).catch(() => {
      if (pending.current === attempt) setReceipt({ authority, result: { state: "indeterminate", stage: "push" } });
    }).finally(() => {
      if (pending.current !== attempt) return;
      pending.current = null;
      setCurrentRun(undefined);
    });
  };
  return <div className="space-y-2 border-t border-zinc-800 pt-2">
    <label className="block">Draft PR title
      <input className="ui-input mt-1 w-full px-2 py-1.5" maxLength={256}
        value={details.title} readOnly={Boolean(action || original)}
        onChange={(event) => setDraft({ ...draft, title: event.target.value })} />
    </label>
    <label className="block">Description
      <textarea className="ui-input mt-1 w-full px-2 py-1.5" maxLength={8192} rows={3}
        value={details.body} readOnly={Boolean(action || original)}
        onChange={(event) => setDraft({ ...draft, body: event.target.value })} />
    </label>
    {!HostedSavedDraftBodySchema.safeParse(details.body).success ? <p role="status">Shorten the description.</p> : null}
    <p className="break-all text-zinc-400">Base commit <code>{base.sha}</code></p>
    {action ? <p role="status">{action === "lookup" ? "Checking draft PR…" : "Creating draft PR…"}</p> : null}
    {result ? <SavedPublicationResult result={result} /> : null}
    {!action && result?.state !== "published" ? <div className="flex flex-wrap justify-end gap-2">
      <button type="button" className={secondaryButton} disabled={!canLookup}
        onClick={() => run("lookup")}>Check draft PR</button>
      {canCompleteDraft ? <button type="button" className={primaryButton} disabled={!canWrite || !canPublish()}
        onClick={() => run("complete_draft")}>Create draft PR</button> : null}
      {!original && !canCompleteDraft ? <button type="button" className={primaryButton} disabled={!canWrite || !canPublish()}
        onClick={() => run("publish")}>Push and create draft PR</button> : null}
    </div> : null}
  </div>;
}

function SavedPublicationResult({ result }: { readonly result: HostedSavedPublicationResult }) {
  switch (result.state) {
    case "published":
      return <p role="status">Draft PR <a className="underline" href={result.pullRequestUrl} target="_blank"
        rel="noopener noreferrer">#{result.pullRequestNumber}</a> · <code>{result.branch}</code>
        {result.baseChanged ? <span className="block">The base branch advanced after review.</span> : null}</p>;
    case "pushed":
      return <p role="status" className="break-all">Verified <code>{result.commitSha}</code> on <code>{result.branch}</code>.</p>;
    case "collision":
      return <p role="status">The GitHub branch or pull request already exists with a different result.</p>;
    case "indeterminate":
      return <p role="status">GitHub has not confirmed the publication. Use Check draft PR to look up the original result.</p>;
    case "unavailable":
      return <p role="status">Draft publication is unavailable for this saved commit.</p>;
  }
}
