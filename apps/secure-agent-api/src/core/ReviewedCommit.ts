import { DefaultGitService, parsePorcelainV2Status, type GitCommandExecutor } from "@repo/git-service";
import { acknowledgeCommitReview, CommitReviewSchema, type ReviewedGitRequest } from "@repo/shared-types";

type Selection = Awaited<ReturnType<DefaultGitService["readStagedSelection"]>>;
type Receipt = { commitSha: string; branchName: string };
export interface CommitRecord {
  binding: string;
  acknowledgment: string;
  author: { name: string; email: string };
  selection: Selection;
  consumedBy?: string;
  receipt?: Receipt;
}

export async function prepareCommit(executor: GitCommandExecutor, request: ReviewedGitRequest, expiresAt: number) {
  const { action, intent, scope, approvalId, toolCallId, checkoutId } = request;
  if (intent.files.some(path => /(?:^|\/)(?:\.env(?:\..*)?|\.dev\.vars(?:\..*)?|\.npmrc|\.netrc|id_rsa|id_ed25519|[^/]*\.(?:pem|key|p12|pfx))$/i.test(path)))
    throw new Error("Sensitive files cannot be included in a commit review");
  if (action.kind !== "prepare") throw new Error("Expected a preparation request");
  const git = new DefaultGitService(executor);
  const workspace = { runId: scope.runId, filesystemRoot: scope.root };
  const selection = await git.readStagedSelection({ workspace, paths: intent.files }, expiresAt);
  const author = action.author ?? {
    name: await git.readConfigValue({ workspace, key: "user.name" }),
    email: await git.readConfigValue({ workspace, key: "user.email" }),
  };
  let remaining = 16384;
  async function readBlob(mode: string, oid: string) {
    if (mode === "000000" && /^0+$/.test(oid)) return null;
    if (!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(oid)) throw new Error("Invalid staged object");
    async function read(flag: string) {
      const result = await executor.execute({ runId: scope.runId, cwd: scope.root, readOnlyProbe: true,
        args: ["--no-replace-objects", "cat-file", flag, oid] });
      if (result.exitCode || result.stderr || result.indexPublication) throw new Error("Missing review object");
      return result.stdout;
    }
    const size = Number(await read("-s"));
    if (!Number.isSafeInteger(size) || size < 0 || size > remaining) throw new Error("Review too large");
    remaining -= size;
    const text = await read("blob");
    const bytes = new TextEncoder().encode("blob " + size + "\0" + text);
    const hash = await crypto.subtle.digest(oid.length === 40 ? "SHA-1" : "SHA-256", bytes);
    if (Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, "0")).join("") !== oid)
      throw new Error("Incomplete staged content");
    return { mode, oid, text };
  }
  const files = [];
  for (const entry of parsePorcelainV2Status(selection.status).entries) {
    if (entry.kind !== "ordinary" || !intent.files.includes(entry.path)) throw new Error("Unsupported staged path");
    files.push({ path: entry.path, before: await readBlob(entry.headMode, entry.headObjectId),
      after: await readBlob(entry.indexMode, entry.indexObjectId) });
  }
  const review = CommitReviewSchema.parse({
    operation: "git_commit", nonce: crypto.randomUUID(), approvalId, toolCallId, checkoutId,
    workspaceId: scope.workspaceId, ref: "refs/heads/" + selection.branchName,
    head: selection.head.startsWith("unborn:") ? "unborn" : selection.head,
    author, message: intent.message, expiresAt, files,
  });
  return { review, selection, acknowledgment: await acknowledgeCommitReview(review) };
}

// The transaction owns the irreversible claim. Never run Git in a storage
// callback that can be retried, or reconstruct a selection on publication.
export async function reviewedCommit(storage: DurableObjectStorage, executor: GitCommandExecutor,
  request: ReviewedGitRequest, verifySession: (tx: DurableObjectTransaction) => Promise<number>, signal?: AbortSignal) {
  const { action, ...bindingFields } = request;
  const binding = JSON.stringify(bindingFields);
  const key = "git-review:" + JSON.stringify([request.sessionId, request.scope.runAttemptId, request.toolCallId]);
  if (action.kind === "prepare") {
    const deadline = await storage.transaction(verifySession);
    const expiresAt = Math.min(deadline, Date.now() + 300000);
    const prepared = await prepareCommit(executor, request, expiresAt);
    await storage.transaction(async tx => {
      if (await verifySession(tx) < expiresAt || expiresAt <= Date.now() || await tx.get(key))
        throw new Error("Review no longer available");
      signal?.throwIfAborted();
      await tx.put<CommitRecord>(key, { binding, acknowledgment: prepared.acknowledgment,
        author: prepared.review.author, selection: prepared.selection });
    });
    return prepared.review;
  }
  const claimed = await storage.transaction(async tx => {
    const deadline = await verifySession(tx);
    const record = await tx.get<CommitRecord>(key);
    if (!record || record.binding !== binding || action.decidedBy !== request.actor ||
        action.acknowledgment !== record.acknowledgment) throw new Error("Review does not match");
    if (action.kind === "receipt") return record;
    if (record.consumedBy || record.selection.expiresAt <= Date.now() || deadline < record.selection.expiresAt)
      throw new Error("Review expired or already used");
    signal?.throwIfAborted();
    const consumed = { ...record, consumedBy: action.decidedBy };
    await tx.put(key, consumed);
    return consumed;
  });
  if (action.kind === "receipt") {
    if (!claimed.receipt || claimed.consumedBy !== action.decidedBy) throw new Error("Commit unconfirmed");
    return claimed.receipt;
  }
  signal?.throwIfAborted();
  const { commitSha, branchName } = await new DefaultGitService(executor).commit({
    workspace: { runId: request.scope.runId, filesystemRoot: request.scope.root },
    paths: request.intent.files, message: request.intent.message, author: claimed.author,
    expectedSelection: claimed.selection,
  });
  const receipt = { commitSha, branchName };
  await storage.put(key, { ...claimed, receipt });
  return receipt;
}
