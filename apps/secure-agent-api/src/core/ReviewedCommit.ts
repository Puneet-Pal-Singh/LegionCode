import { DefaultGitService, GitServiceError, parsePorcelainV2Status, type GitCommandExecutor } from "@repo/git-service";
import { HostedReceiptLookupSchema, ReviewedGitRefusalSchema, type HostedReceiptLookup } from "@repo/shared-types";
import { acknowledgeCommitReview, CommitDetailSchema, displayCommitReview, MAX_REVIEW_BYTES, type ReviewedGitRequest } from "@repo/shared-types";

type Selection = Awaited<ReturnType<DefaultGitService["readStagedSelection"]>>;
type Receipt = { commitSha: string; branchName: string };
type ReviewExecutor = (startDispatch?: () => void) => GitCommandExecutor;
export interface CommitRecord {
  binding: string;
  lookupBinding?: string;
  conflict?: true;
  refusalBinding?: string;
  acknowledgment: string;
  author: { name: string; email: string };
  selection: Omit<Selection, "status">;
  chunks: number;
  consumedBy?: string;
  pendingDispatch?: boolean;
  cancelled?: true;
  receipt?: Receipt;
}

function assertReviewablePaths(paths: readonly string[]) {
  const sensitive = /^(?:\.git|\.ssh|\.aws|\.gnupg|\.npmrc|\.netrc|\.git-credentials|credentials(?:\.json)?|\.dev\.vars(?:\..*)?|\.env(?:\..*)?|id_(?:rsa|dsa|ed25519|ecdsa)|.*\.(?:pem|key|p12|pfx))$/is;
  if (paths.some(path => /(?:^|\/)\.docker\/config\.json$/i.test(path) ||
      path.split("/").some(part => sensitive.test(part))))
    throw new Error("Remove sensitive paths from the staged selection before review.");
}

export async function prepareCommit(executor: GitCommandExecutor, request: ReviewedGitRequest, expiresAt: number) {
  const { action, intent, scope, approvalId, toolCallId, checkoutId } = request;
  if (action.kind !== "prepare") throw new Error("Expected a preparation request");
  assertReviewablePaths(intent.files);
  const git = new DefaultGitService(executor);
  const workspace = { runId: scope.runId, filesystemRoot: scope.root };
  const selection = await git.readStagedSelection({ workspace, paths: intent.files }, expiresAt);
  const author = action.author ?? {
    name: await git.readConfigValue({ workspace, key: "user.name" }),
    email: await git.readConfigValue({ workspace, key: "user.email" }),
  };
  const entries = parsePorcelainV2Status(selection.status).entries;
  const ids = new Set<string>();
  for (const entry of entries) {
    if (entry.kind !== "ordinary") throw new Error("Unsupported staged path");
    for (const id of [entry.headObjectId, entry.indexObjectId]) {
      if (!/^0+$/.test(id)) ids.add(id);
    }
  }
  const blobs = await readReviewBlobs(executor, request, ids);
  let remaining = MAX_REVIEW_BYTES;
  function readBlob(mode: string, oid: string) {
    if (mode === "000000" && /^0+$/.test(oid)) return null;
    const text = blobs.get(oid);
    if (text === undefined || (remaining -= text.length) < 0) throw new Error("Review too large");
    return { mode, oid, text };
  }
  const files = [];
  for (const entry of entries) {
    if (entry.kind !== "ordinary") throw new Error("Unsupported staged path");
    files.push({ path: entry.path, before: readBlob(entry.headMode, entry.headObjectId),
      after: readBlob(entry.indexMode, entry.indexObjectId) });
  }
  const detail = CommitDetailSchema.parse({
    review: { operation: "git_commit", nonce: crypto.randomUUID(), approvalId, toolCallId, checkoutId,
      workspaceId: scope.workspaceId, expiresAt, fileCount: files.length },
    ref: "refs/heads/" + selection.branchName,
    head: selection.head.startsWith("unborn:") ? "unborn" : selection.head,
    author, message: intent.message, files,
  });
  return { detail, selection, acknowledgment: await acknowledgeCommitReview(detail.review, displayCommitReview(detail)) };
}

async function readReviewBlobs(executor: GitCommandExecutor, { scope }: ReviewedGitRequest, ids: Set<string>) {
  const result = await executor.execute({ runId: scope.runId, cwd: scope.root, readOnlyProbe: true,
    args: ["--no-replace-objects", "cat-file", "--batch"], stdin: [...ids].join("\n") + "\n" });
  if (result.exitCode !== 0 || result.stderr || result.indexPublication || /[\0\uFFFD]/.test(result.stdout))
    throw new Error("Complete UTF-8 review required");
  const bytes = new TextEncoder().encode(result.stdout);
  const decode = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const blobs = new Map<string, string>();
  let cursor = 0;
  for (const id of ids) {
    const newline = bytes.indexOf(10, cursor);
    if (newline < 0) throw new Error("Incomplete blob header");
    const header = decode.decode(bytes.subarray(cursor, newline));
    const size = Number(header.split(" ")[2]);
    const end = newline + 1 + size;
    if (header !== id + " blob " + size || !Number.isSafeInteger(size) || size < 0 || bytes[end] !== 10)
      throw new Error("Incomplete blob");
    const text = decode.decode(bytes.subarray(newline + 1, end));
    const data = new TextEncoder().encode("blob " + size + "\0" + text);
    const hash = await crypto.subtle.digest(id.length === 40 ? "SHA-1" : "SHA-256", data);
    if (Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, "0")).join("") !== id)
      throw new Error("Staged blob identity mismatch");
    blobs.set(id, text);
    cursor = end + 1;
  }
  if (cursor !== bytes.length) throw new Error("Unexpected blob data");
  return blobs;
}

function reviewKey(request: ReviewedGitRequest | HostedReceiptLookup) {
  return "git-review:" + JSON.stringify([request.sessionId, request.scope.runAttemptId, request.toolCallId]);
}

async function digest(value: unknown) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",
    new TextEncoder().encode(JSON.stringify(value))))).join(".");
}

export async function lookupHostedReceipt(tx: DurableObjectTransaction, request: HostedReceiptLookup) {
  const key = reviewKey(request);
  const record = await tx.get<CommitRecord>(key);
  if (!record || record.lookupBinding !== await digest(request))
    throw new Error("Commit unconfirmed");
  // Compete with the publish claim in the original session transaction.
  // A delayed request must see the cancellation before it can enter Git.
  if (record.consumedBy === undefined && !record.receipt && !record.conflict) {
    if (!record.cancelled) await tx.put(key, { ...record, cancelled: true });
    return { kind: "conflict" as const };
  }
  if (record.consumedBy !== request.actor) throw new Error("Commit unconfirmed");
  if (record.cancelled || record.conflict) return { kind: "conflict" as const };
  if (!record.receipt) throw new Error("Commit unconfirmed");
  return record.receipt;
}

// The transaction owns the irreversible claim. Never run Git in a storage
// callback that can be retried, or reconstruct a selection on publication.
export async function reviewedCommit(storage: DurableObjectStorage, executor: ReviewExecutor,
  request: ReviewedGitRequest, verifySession: (tx: DurableObjectTransaction) => Promise<number>, signal?: AbortSignal,
  expectedBranch?: string) {
  const { action, ...bindingFields } = request;
  if (action.kind === "publish") assertReviewablePaths(request.intent.files);
  const binding = await digest(bindingFields);
  const key = reviewKey(request);
  if (action.kind === "prepare") {
    const { intent: _intent, ...identity } = bindingFields;
    const lookupBinding = identity.hostedOperationId
      ? await digest(HostedReceiptLookupSchema.parse({ ...identity, action: { kind: "lookup" } }))
      : undefined;
    const deadline = await storage.transaction(verifySession);
    const expiresAt = Math.min(deadline, Date.now() + 300000);
    const prepared = await prepareCommit(executor(), request, expiresAt);
    if (expectedBranch !== undefined && prepared.selection.branchName !== expectedBranch)
      throw new Error("Checkout branch changed");
    await storage.transaction(async tx => {
      if (await verifySession(tx) < expiresAt || expiresAt <= Date.now() || await tx.get(key))
        throw new Error("Review no longer available");
      signal?.throwIfAborted();
      // Keep large selections below the per-value storage limit. Status has
      // paths, object identities and modes only. Blob contents never enter storage.
      const { status, ...selection } = prepared.selection;
      const parts = status.match(/[\s\S]{1,16384}/gu) ?? [];
      for (const [i, part] of parts.entries()) await tx.put(key + ":" + i, part);
      await tx.put<CommitRecord>(key, { binding, acknowledgment: prepared.acknowledgment,
        ...(lookupBinding ? { lookupBinding } : {}),
        author: prepared.detail.author, selection, chunks: parts.length });
    });
    return prepared.detail;
  }
  // The request digest includes the owner, scope, lease generation and intent.
  // Bind locked parent refusals separately from confirmed non-dispatch.
  const refusalBinding = expectedBranch === undefined && !request.hostedOperationId && action.kind !== "cancel"
    ? await digest([binding, action.decidedBy, action.acknowledgment]) : undefined;
  const parentBinding = refusalBinding && request.scope.root === "/home/sandbox/checkouts/" + request.checkoutId
    ? await digest(["parent_changed", refusalBinding]) : undefined;
  const claimed = await storage.transaction(async tx => {
    const deadline = await verifySession(tx);
    const record = await tx.get<CommitRecord>(key);
    if (!record || (expectedBranch !== undefined && record.selection.branchName !== expectedBranch) ||
        record.binding !== binding || action.decidedBy !== request.actor ||
        action.acknowledgment !== record.acknowledgment) throw new Error("Review does not match");
    if (action.kind === "cancel" && !record.cancelled && (!record.consumedBy || record.pendingDispatch)) {
      const cancelled = { ...record, cancelled: true as const, pendingDispatch: false };
      await tx.put(key, cancelled);
      return { record: cancelled, status: "" };
    }
    if (action.kind !== "publish") {
      if (record.refusalBinding !== undefined && !(deadline >= record.selection.expiresAt && deadline > Date.now()))
        throw new Error("Commit unconfirmed");
      return { record, status: "" };
    }
    if (record.cancelled || record.consumedBy)
      throw new Error("Review expired or already used");
    if (record.selection.expiresAt <= Date.now() || deadline < record.selection.expiresAt) {
      if (!record.lookupBinding) {
        if (expectedBranch !== undefined || deadline < record.selection.expiresAt ||
            record.receipt || record.pendingDispatch || record.conflict)
          throw new Error("Review expired");
        signal?.throwIfAborted();
      }
      const expired = { ...record, consumedBy: action.decidedBy, conflict: true as const,
        ...(refusalBinding ? { refusalBinding, pendingDispatch: false } : {}) };
      await tx.put(key, expired);
      return { record: expired, status: "", expired: true };
    }
    signal?.throwIfAborted();
    const consumed = { ...record, consumedBy: action.decidedBy, pendingDispatch: true };
    await tx.put(key, consumed);
    let status = "";
    for (let i = 0; i < record.chunks; i++) {
      const part = await tx.get<string>(key + ":" + i);
      if (!part) throw new Error("Incomplete selection");
      status += part;
    }
    return { record: consumed, status };
  });
  const { record, status } = claimed;
  if (action.kind === "cancel") return { cancelled: record.cancelled === true };
  const refusal = (kind: "not_dispatched" | "parent_changed" = "not_dispatched") => ReviewedGitRefusalSchema.parse({
    kind, acknowledgment: record.acknowledgment,
  });
  if (action.kind === "receipt") {
    if (record.consumedBy !== action.decidedBy) throw new Error("Commit unconfirmed");
    if (record.receipt && record.refusalBinding === undefined) return record.receipt;
    if (record.refusalBinding && record.conflict === true && record.pendingDispatch === false &&
        !record.cancelled && !record.lookupBinding && !record.receipt) {
      if (record.refusalBinding === refusalBinding) return refusal();
      if (record.refusalBinding === parentBinding && record.selection.branchName === "task/" + request.checkoutId)
        return refusal("parent_changed");
    }
    throw new Error("Commit unconfirmed");
  }
  if (claimed.expired && !record.lookupBinding) return refusal();
  if (record.conflict) return { kind: "conflict" as const };
  // Both review owners use SQLite. Compete with authenticated cancellation
  // on the claim itself, synchronously at the last local step before dispatch.
  // A consumed legacy record without pendingDispatch is never safe to retract.
  let started = false;
  let closed = false;
  let expiredBeforeDispatch = false;
  const startDispatch = () => {
    signal?.throwIfAborted();
    if (closed || started || expiredBeforeDispatch)
      throw new Error("Review no longer available");
    if (record.selection.expiresAt <= Date.now()) {
      // The toolbox can wrap this exception as an unknown execution result.
      expiredBeforeDispatch = true;
      throw new Error("Review no longer available");
    }
    storage.transactionSync(() => {
      const current = storage.kv.get<CommitRecord>(key);
      if (!current?.pendingDispatch || current.cancelled || current.consumedBy !== action.decidedBy ||
          current.binding !== binding || current.acknowledgment !== action.acknowledgment)
        throw new Error("Review no longer available");
      storage.kv.put(key, { ...current, pendingDispatch: false });
    });
    started = true;
  };
  const settleRefusal = async (proof?: "not_dispatched" | "parent_changed") => {
    await storage.transaction(async tx => {
      const current = await tx.get<CommitRecord>(key);
      if (!current || current.binding !== binding || current.acknowledgment !== action.acknowledgment ||
          current.consumedBy !== action.decidedBy || current.receipt)
        throw new Error("Commit unconfirmed");
      if (proof) {
        const deadline = await verifySession(tx);
        if (current.pendingDispatch !== (proof === "not_dispatched") || current.cancelled || current.conflict ||
            current.refusalBinding || current.lookupBinding || !(deadline >= record.selection.expiresAt && deadline > Date.now()) ||
            current.selection.head !== record.selection.head || current.selection.branchName !== record.selection.branchName)
          throw new Error("Commit unconfirmed");
        signal?.throwIfAborted();
      }
      if (!current.cancelled && !current.conflict)
        await tx.put(key, { ...current, pendingDispatch: false, conflict: true,
          ...(proof ? { refusalBinding: proof === "parent_changed" ? parentBinding : refusalBinding } : {}) });
    });
    return { kind: "conflict" as const };
  };
  // Only this claim holder knows Git hasn't started. Once dispatched, an
  // abort alone cannot tell us whether the ref advanced.
  const checkParent = !!parentBinding && !record.lookupBinding && record.selection.branchName === "task/" + request.checkoutId;
  let receipt: Receipt;
  try {
    signal?.throwIfAborted();
    const { commitSha, branchName } = await new DefaultGitService(executor(startDispatch)).commit({
      workspace: { runId: request.scope.runId, filesystemRoot: request.scope.root },
      paths: request.intent.files, message: request.intent.message, author: record.author,
      ...(checkParent ? { confirmParentMismatch: true } : {}),
      expectedSelection: { ...record.selection, status },
    });
    if (!started) throw new Error("Commit dispatch unconfirmed");
    receipt = { commitSha, branchName };
  } catch (error) {
    // Fence delayed execution before recording non-dispatch. Session and
    // transport errors cannot confirm a selection refusal.
    closed = true;
    if (!started) {
      const selectionRefused = error instanceof GitServiceError &&
        (error.code === "git_artifact_conflict" || error.code === "invalid_git_input");
      if (!record.lookupBinding && expectedBranch === undefined && (expiredBeforeDispatch || selectionRefused)) {
        await settleRefusal("not_dispatched");
        signal?.throwIfAborted();
        return refusal();
      }
      await settleRefusal();
      throw error;
    }
    if (checkParent && error instanceof GitServiceError && error.code === "git_commit_parent_changed") {
      await settleRefusal("parent_changed");
      signal?.throwIfAborted();
      return refusal("parent_changed");
    }
    // Only a definitive pre-publication refusal permits fresh review.
    if (!record.lookupBinding || !(error instanceof GitServiceError) ||
        (error.code !== "git_artifact_conflict" && error.code !== "git_commit_hook_rejected"))
      throw error;
    return settleRefusal();
  }
  await storage.put(key, { ...record, pendingDispatch: false, receipt });
  return receipt;
}
