import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";

const accountPattern = /^[a-f0-9]{32}(?![\s\S])/u;
const sourcePattern = /^[a-f0-9]{40}(?![\s\S])/u;
const sha256Pattern = /^[a-f0-9]{64}(?![\s\S])/u;
const digestPattern = /^sha256:[a-f0-9]{64}(?![\s\S])/u;
const runNumber = /^[1-9][0-9]{0,31}(?![\s\S])/u;
const repositoryComponent = "[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*";
const repositoryPattern = new RegExp(`^${repositoryComponent}(?:/${repositoryComponent})*(?![\\s\\S])`, "u");
const createPrivateFile = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;
const statOptions = { bigint: true };
// The package verifier bounds the tar to 260 entries. Even with three records
// per blob there is room for the credential, manifest and final receipt records.
const maxRecords = 1_024;
const maxJournalBytes = 2 * 1024 * 1024;

/** The directory is one operator-owned canonical location shared by all Dev
 * publications. A retained repository lock cannot be bypassed by a new digest. */
export function openNativeDevOciPublicationJournal(input) {
  const { stateDirectory, tag } = input;
  const { journalPath, lockPath } = publicationPaths(input);
  const scope = publicationScope(input, tag);
  const uid = BigInt(process.getuid());
  const directory = openSync(stateDirectory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  let lock;
  let journal;
  let lockStamp;
  let journalStamp;
  let state = Object.freeze({ ...scope, sequence: 0, phase: "prepared" });
  let failed = false;
  let closed = false;

  function checkDirectory() {
    checkDirectoryIdentity(directory, stateDirectory, uid);
  }

  function checkFile(fd, path, previous) {
    return checkFileIdentity(fd, path, uid, previous);
  }

  function releaseLock() {
    checkDirectory();
    checkFile(lock, lockPath, lockStamp);
    unlinkSync(lockPath);
    fsyncSync(directory);
  }

  function closeDescriptors() {
    try {
      if (journal !== undefined) closeSync(journal);
    } finally {
      try { if (lock !== undefined) closeSync(lock); }
      finally { closeSync(directory); }
    }
  }

  function checkLive() {
    assert(!failed && !closed, "ORIGINAL_RETAINED_NO_RETRY");
    checkDirectory();
    checkFile(lock, lockPath, lockStamp);
    checkFile(journal, journalPath, journalStamp);
  }

  function append(record) {
    const bytes = Buffer.from(`${JSON.stringify(record)}\n`);
    writeFileSync(journal, bytes);
    fsyncSync(journal);
    const next = checkFile(journal, journalPath);
    assert(next.size === journalStamp.size + BigInt(bytes.length), "FILE_UNAVAILABLE");
    journalStamp = next;
  }

  try {
    checkDirectory();
    // A known duplicate does not acquire a repository lock.
    rejectExistingPath(journalPath);
    lock = openExclusive(lockPath);
    checkDirectory();
    checkFile(lock, lockPath);
    try {
      journal = openSync(journalPath, createPrivateFile | constants.O_APPEND, 0o600);
    } catch (error) {
      if (error?.code === "EEXIST") {
        // A racing original settled between the lookup and our lock. This lock
        // is still unbound and this invocation has not opened any operation.
        releaseLock();
        throw failure("ORIGINAL_RETAINED_NO_RETRY");
      }
      throw error;
    }
    journalStamp = checkFile(journal, journalPath);
    writeFileSync(lock, `${JSON.stringify(scope)}\n`);
    fsyncSync(lock);
    lockStamp = checkFile(lock, lockPath);
    append(state);
    fsyncSync(directory);
  } catch (error) {
    closeDescriptors();
    throw error;
  }

  return Object.freeze({
    journalPath,
    readIntent() {
      checkLive();
      return state;
    },
    recordIntent(update) {
      checkLive();
      const next = nextState(state, update, scope);
      try {
        append(next);
        if (next.phase === "published") {
          // A concurrent reader may see an append before its fsync. This marker
          // becomes visible only after the exact receipt itself was synced.
          append(publishedMarker(next.sequence));
        }
      } catch (error) {
        failed = true;
        throw error;
      }
      state = next;
    },
    close() {
      if (closed) return;
      closed = true;
      try {
        // The same exact retained journal and lock must still be present at
        // release. Every other exit leaves both on disk for the owner.
        if (!failed && state.phase === "published") {
          checkDirectory();
          checkFile(journal, journalPath, journalStamp);
          releaseLock();
        }
      } finally {
        closeDescriptors();
      }
    },
  });
}

/** Read the original persisted receipt without taking or removing any lock. */
export function readNativeDevOciPublicationReceipt(input) {
  const { stateDirectory } = input;
  const { journalPath } = publicationPaths(input);
  const uid = BigInt(process.getuid());
  let directory;
  let journal;
  try {
    directory = openSync(stateDirectory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    checkDirectoryIdentity(directory, stateDirectory, uid);
    journal = openSync(journalPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const original = checkFileIdentity(journal, journalPath, uid);
    assert(original.size > 0n && original.size <= BigInt(maxJournalBytes));
    const bytes = Buffer.alloc(Number(original.size));
    for (let offset = 0; offset < bytes.length;) {
      const size = readSync(journal, bytes, offset, bytes.length - offset, offset);
      assert(size > 0);
      offset += size;
    }
    checkFileIdentity(journal, journalPath, uid, original);
    checkDirectoryIdentity(directory, stateDirectory, uid);
    return readPublishedRecord(bytes, input);
  } catch {
    throw failure("PUBLISHED_RECEIPT_UNAVAILABLE");
  } finally {
    try { if (journal !== undefined) closeSync(journal); }
    finally { if (directory !== undefined) closeSync(directory); }
  }
}

function readPublishedRecord(bytes, input) {
  const lines = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes).split("\n");
  assert(lines.pop() === "" && lines.length >= 2 && lines.length <= maxRecords + 1);
  const marker = lines.pop();
  const prepared = lines.shift();
  const scope = publicationScope(input, JSON.parse(prepared)?.tag);
  let current = { ...scope, sequence: 0, phase: "prepared" };
  assert(prepared === JSON.stringify(current));
  for (const line of lines) {
    const { phase, pendingAction, receipt } = JSON.parse(line);
    current = nextState(current, { phase, pendingAction, receipt }, scope);
    assert(line === JSON.stringify(current));
  }
  assert(current.phase === "published" && marker === JSON.stringify(publishedMarker(current.sequence)));
  return current.receipt;
}

function publishedMarker(sequence) {
  return { syncedPublishedSequence: sequence };
}

function publicationPaths({
  stateDirectory, accountId, repository, archiveSha256, sourceReceiptSha256, imageDigest, sourceCommit,
}) {
  assert(typeof stateDirectory === "string" && isAbsolute(stateDirectory) &&
    matches(accountId, accountPattern) && matches(sourceCommit, sourcePattern) &&
    matches(archiveSha256, sha256Pattern) && matches(sourceReceiptSha256, sha256Pattern) &&
    matches(imageDigest, digestPattern) && typeof repository === "string" && repository.length <= 180 &&
    matches(repository, repositoryPattern) &&
    !repository.startsWith("legioncode-nq-"));
  const repositoryKey = createHash("sha256").update(JSON.stringify([accountId, repository])).digest("hex");
  return {
    lockPath: join(stateDirectory, `${repositoryKey}.lock`),
    journalPath: join(stateDirectory, `${repositoryKey}-${imageDigest.slice(7)}.jsonl`),
  };
}

function publicationScope({ accountId, repository, archiveSha256, sourceReceiptSha256, imageDigest, sourceCommit }, tag) {
  assert(matches(tag, new RegExp(`^source-${sourceCommit}-[a-f0-9]{32}(?![\\s\\S])`, "u")));
  return {
    version: 1, purpose: "native_dev_oci_publication", accountId, repository, tag,
    archiveSha256, sourceReceiptSha256, imageDigest, sourceCommit,
  };
}

function nextState(current, update, scope) {
  assert(onlyKeys(update, ["phase", "pendingAction", "receipt"]) &&
    current.sequence + 1 < maxRecords && !["published", "unknown"].includes(current.phase));
  const { phase, pendingAction, receipt } = update;
  const original = current.pendingAction;
  const next = { ...current, sequence: current.sequence + 1, phase };
  if (phase === "unknown") {
    assert(pendingAction === undefined && receipt === undefined);
    return Object.freeze(next);
  }
  if (phase === "credential-pending") {
    assert(current.phase === "prepared" && !current.credentialAcquired && receipt === undefined &&
      onlyKeys(pendingAction, ["method", "kind"]) && pendingAction.method === "POST" &&
      pendingAction.kind === "credential");
    return Object.freeze({ ...next, pendingAction: Object.freeze({ ...pendingAction }) });
  }
  if (phase === "prepared") {
    assert(current.phase === "credential-pending" && pendingAction === undefined && receipt === undefined);
    return Object.freeze({ ...next, credentialAcquired: true, pendingAction: undefined });
  }
  if (phase === "published") {
    assert(current.phase === "publishing" && original?.manifestDigest === scope.imageDigest &&
      pendingAction === undefined && receiptMatches(receipt, scope));
    return Object.freeze({ ...next, pendingAction: undefined, receipt: Object.freeze({ ...receipt }) });
  }
  assert(phase === "publishing" && current.credentialAcquired === true && receipt === undefined &&
    canRecordPublicationAction(original, pendingAction, scope.imageDigest));
  return Object.freeze({ ...next, pendingAction: pendingAction && Object.freeze({ ...pendingAction }) });
}

function canRecordPublicationAction(original, action, imageDigest) {
  if (action === undefined) return original?.method === "PUT" && original.blobDigest !== undefined;
  if (!onlyKeys(action, ["method", "blobDigest", "manifestDigest", "uploadPathSha256"])) return false;
  if (original?.method === "POST" && original.blobDigest) {
    return action.method === "PUT" && action.blobDigest === original.blobDigest &&
      action.manifestDigest === undefined && matches(action.uploadPathSha256, sha256Pattern);
  }
  if (original !== undefined || action.uploadPathSha256 !== undefined) return false;
  return (action.method === "POST" && action.manifestDigest === undefined && matches(action.blobDigest, digestPattern)) ||
    (action.method === "PUT" && action.blobDigest === undefined && action.manifestDigest === imageDigest);
}

function receiptMatches(receipt, scope) {
  const exact = {
    accountId: scope.accountId, repository: scope.repository, tag: scope.tag,
    archiveSha256: scope.archiveSha256, sourceReceiptSha256: scope.sourceReceiptSha256,
    imageDigest: scope.imageDigest, sourceCommit: scope.sourceCommit,
    image: `registry.cloudflare.com/${scope.accountId}/${scope.repository}@${scope.imageDigest}`,
    published: true, runtimeQualified: false,
  };
  return onlyKeys(receipt, [...Object.keys(exact), "helperSha256", "policySourceSha256", "workflowRunId", "workflowRunAttempt"]) &&
    Object.entries(exact).every(([key, value]) => receipt[key] === value) &&
    matches(receipt.helperSha256, sha256Pattern) && matches(receipt.policySourceSha256, sha256Pattern) &&
    matches(receipt.workflowRunId, runNumber) && matches(receipt.workflowRunAttempt, runNumber);
}

function privateMode(info, uid) {
  return info.uid === uid && (info.mode & 0o077n) === 0n;
}

function checkDirectoryIdentity(fd, path, uid) {
  const held = fstatSync(fd, statOptions);
  const current = lstatSync(path, statOptions);
  assert(realpathSync(path) === path && held.isDirectory() && current.isDirectory() && sameInode(held, current) &&
    privateMode(held, uid) && privateMode(current, uid), "DIRECTORY_UNAVAILABLE");
}

function checkFileIdentity(fd, path, uid, previous) {
  const held = fstatSync(fd, statOptions);
  const current = lstatSync(path, statOptions);
  assert(held.isFile() && current.isFile() && held.nlink === 1n && current.nlink === 1n &&
    sameInode(held, current) && privateMode(held, uid) && privateMode(current, uid) &&
    sameFileStamp(held, current) && (previous === undefined ||
      (sameInode(held, previous) && sameFileStamp(held, previous))), "FILE_UNAVAILABLE");
  return held;
}

function sameInode(left, right) {
  return left.dev === right.dev && left.ino === right.ino;
}

function sameFileStamp(left, right) {
  return left.size === right.size && left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs;
}

function matches(value, pattern) {
  return typeof value === "string" && pattern.test(value);
}

function onlyKeys(record, keys) {
  return record !== null && typeof record === "object" && Object.getPrototypeOf(record) === Object.prototype &&
    Reflect.ownKeys(record).every(key => keys.includes(key));
}

function rejectExistingPath(path) {
  try { lstatSync(path, statOptions); }
  catch (error) { if (error?.code === "ENOENT") return; throw error; }
  throw failure("ORIGINAL_RETAINED_NO_RETRY");
}

function openExclusive(path) {
  try { return openSync(path, createPrivateFile, 0o600); }
  catch (error) { if (error?.code === "EEXIST") throw failure("ORIGINAL_RETAINED_NO_RETRY"); throw error; }
}

function assert(condition, code = "RECORD_INVALID") {
  if (!condition) throw failure(code);
}

function failure(code) {
  return new Error(`NATIVE_DEV_OCI_JOURNAL_${code}`);
}
