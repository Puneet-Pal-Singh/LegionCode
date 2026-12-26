import type { LifecycleEventStore, TurnAdmissionRecord } from "@repo/persistence";
import {
  appServerJsonByteLength, LifecycleEventSchema, TurnDiffPayloadSchema, TurnIdSchema,
  TurnWorkspaceSnapshotSchema, type LifecycleEvent, type TurnDiffPayload,
} from "@repo/platform-protocol";
import { isPlanInspectionTool } from "@repo/runtime-kernel/ports";
import type { Env } from "../../../types/ai";
import { readLatestTurnDiff } from "../../edit-artifacts/HostedTurnDiffReader";

const opening = ["turn.queued", "turn.started", "run_attempt.started"];
const terminal = new Set(["turn.completed", "turn.failed", "turn.interrupted",
  "run_attempt.succeeded", "run_attempt.failed", "run_attempt.interrupted"]);

// Read through the empty tail. A short page can just be the replay byte limit.
async function completedHistory(store: LifecycleEventStore, admission: TurnAdmissionRecord) {
  const turnId = TurnIdSchema.parse(admission.turnId);
  const history: LifecycleEvent[] = [];
  let bytes = 0;
  for (let page = 0; page < 128; page++) {
    const result = await store.replay({ turnId, afterSequence: history.length || null,
      limit: 128, maxBytes: 12_000_000 });
    if (!result.events.length) {
      if (result.nextSequence !== null || history.at(-1)?.type !== "turn.completed" ||
          history.at(-2)?.type !== "run_attempt.succeeded" ||
          history.slice(0, -2).some(event => terminal.has(event.type))) return null;
      return history;
    }
    for (const raw of result.events) {
      bytes += appServerJsonByteLength(raw);
      if (bytes > 12_000_000) return null;
      const event = LifecycleEventSchema.parse(raw);
      if (event.sequence !== history.length + 1 || event.turnId !== turnId ||
          event.threadId !== admission.threadId || event.runAttemptId !== admission.runAttemptId ||
          event.producer.kind !== "runtime_kernel" || !["runtime-kernel-native", "brain-delegated-run"].includes(event.producer.id) ||
          (history.length > 0 && history[0]?.producer.id !== event.producer.id) ||
          (history.length < opening.length ? event.type !== opening[history.length] : opening.includes(event.type)))
        return null;
      history.push(event);
    }
    if (result.nextSequence !== history.length) return null;
  }
  return null;
}

function finalAnswer(events: LifecycleEvent[]) {
  const deltas = events.flatMap(event => event.type === "assistant_message.delta" &&
    event.payload.phase === "final_answer" ? [event] : []);
  const first = deltas[0];
  if (!first?.itemId) return null;
  const item = events.filter(event => "itemId" in event && event.itemId === first.itemId);
  const end = item.at(-1);
  if (item[0]?.type !== "item.started" || item[0].payload.kind !== "assistant_message" ||
      end?.type !== "item.completed" || typeof end.payload.result.output !== "string" ||
      item.length !== deltas.length + 2 || deltas.some((delta, index) =>
        delta !== item[index + 1] || typeof delta.payload.delta !== "string")) return null;
  const output = end.payload.result.output;
  return output && output === deltas.map(event => event.payload.delta).join("") ? output : null;
}

// Native repository Plans omit artifact capture. Match the structured planner's
// final item and inspection-only history before accepting a snapshot-free answer.
function nativePlanAnswer(events: LifecycleEvent[], turnId: string) {
  const planItem = `itm_${turnId.slice(4)}_plan`;
  const inspections = new Map<string, { itemId: string; name: string }>();
  for (const event of events) {
    if (event.type.startsWith("workspace.") || event.type.startsWith("artifact.") ||
        event.type.startsWith("approval.") || event.type.startsWith("hook.") ||
        event.type === "turn.diff_updated") return null;
    if (event.type === "assistant_message.delta" &&
        (event.itemId !== planItem || event.payload.phase !== "final_answer")) return null;
    if (event.type === "tool_call.started") {
      const name = event.payload.toolName;
      if (!name || !isPlanInspectionTool(name) || inspections.has(event.toolCallId)) return null;
      inspections.set(event.toolCallId, { itemId: event.itemId, name });
    } else if ("toolCallId" in event && event.type.startsWith("tool_call.")) {
      const call = inspections.get(event.toolCallId);
      if (!call || call.itemId !== event.itemId ||
          ("toolName" in event.payload && event.payload.toolName && event.payload.toolName !== call.name)) return null;
    }
  }
  return finalAnswer(events);
}

const sensitive = /(?:^|\/)(?:\.env(?:\.|$)|\.dev\.vars(?:\.|$)|\.(?:ssh|aws|gnupg)(?:\/|$)|\.(?:npmrc|netrc|pypirc|git-credentials)$|credentials(?:\.|$)|id_(?:rsa|ed25519|ecdsa|dsa)|[^/]*\.(?:pem|p12|pfx|key)$)/iu;

function safePath(path: string) {
  return !sensitive.test(path) && !/["\\\p{Cc}]|(?:^|\/)\.{1,2}(?:\/|$)/u.test(path);
}

// A final newline and matching numstat alone cannot detect missing trailing context.
function completeHunks(body: string, file: TurnDiffPayload["files"][number]) {
  const [headers, ...hunks] = body.split(/^@@ /mu);
  if (!headers || file.status === "unchanged") return false;
  const { path, previousPath, status } = file;
  if (previousPath) {
    const action = status === "renamed" ? "rename" : "copy";
    if (!headers.includes(`${action} from ${previousPath}\n${action} to ${path}\n`)) return false;
  }
  if (!hunks.length && !previousPath && !/^(?:new file|deleted file|new) mode \d+$/mu.test(headers)) return false;
  let additions = 0;
  let deletions = 0;
  for (const hunk of hunks) {
    const [range, ...lines] = hunk.slice(0, -1).split("\n");
    const counts = /^-\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/u.exec(range ?? "");
    if (!counts) return false;
    let before = Number(counts[1] ?? 1);
    let after = Number(counts[2] ?? 1);
    for (const line of lines) {
      if (line.startsWith("+")) { additions++; after--; }
      else if (line.startsWith("-")) { deletions++; before--; }
      else if (line.startsWith(" ")) { before--; after--; }
      else if (line !== "\\ No newline at end of file") return false;
    }
    if (before || after) return false;
  }
  return additions === file.additions && deletions === file.deletions;
}

function safePatch({ patch, files, startSnapshot, terminalSnapshot }: TurnDiffPayload) {
  if (patch.length > 24_000 || !patch.endsWith("\n") || startSnapshot.treeId === terminalSnapshot.treeId ||
      /^(?:GIT binary patch|Binary files )/mu.test(patch)) return false;
  const sections = patch.split(/^diff --git /mu);
  if (sections.shift() !== "" || !files.length || sections.length !== files.length) return false;
  return files.every((file, index) => {
    const { path, previousPath, status } = file;
    const section = sections[index]!;
    if (!safePath(path) || (previousPath !== null && !safePath(previousPath)) ||
        ((status === "renamed" || status === "copied") !== !!previousPath) ||
        !section.startsWith(`a/${previousPath ?? path} b/${path}\n`)) return false;
    return completeHunks(section.slice(section.indexOf("\n") + 1), file);
  });
}

export async function readCompletedEvidence(env: Env, store: LifecycleEventStore, admission: TurnAdmissionRecord, runMode: string) {
  const events = await completedHistory(store, admission);
  const started = events?.[1];
  const attempt = events?.[2];
  if (!events || started?.type !== "turn.started" || attempt?.type !== "run_attempt.started" ||
      started.payload.revisionOfTurnId !== (admission.revisionOfTurnId ?? undefined) ||
      started.payload.continuationOfTurnId !== (admission.continuationOfTurnId ?? undefined) ||
      started.payload.originalPromptId !== (admission.originalPromptId ?? undefined)) return null;

  if (runMode === "plan" && attempt.payload.executionCapability === "repository" &&
      attempt.producer.id === "runtime-kernel-native") {
    if (admission.harnessSelection?.selection != null) return null;
    return nativePlanAnswer(events, admission.turnId);
  }

  const captures = events.flatMap(event => event.type === "workspace.snapshot_captured" ? [event] : []);
  const updates = events.flatMap(event => event.type === "turn.diff_updated" ? [event] : []);
  if (events.some(event => event.type === "workspace.snapshot_unavailable")) return null;
  if (attempt.payload.executionCapability === "conversation")
    return captures.length || updates.length ? null : finalAnswer(events);

  const update = updates[0];
  if (captures.length !== 2 || updates.length !== 1 || !update) return null;
  const diff = TurnDiffPayloadSchema.parse(update.payload.diff);
  if (diff.turnId !== admission.turnId || diff.patch.length > 24_000) return null;
  for (const [index, snapshot] of [diff.startSnapshot, diff.terminalSnapshot].entries()) {
    const capture = captures[index]!;
    const bundle = capture.payload.snapshot;
    if (!bundle || typeof bundle !== "object" || Array.isArray(bundle) || capture.sequence >= update.sequence ||
        snapshot.phase !== (index ? "terminal" : "start") || snapshot.snapshotKey !== diff.turnId ||
        JSON.stringify(TurnWorkspaceSnapshotSchema.parse(bundle.snapshot)) !== JSON.stringify(snapshot)) return null;
  }
  // The hosted reader also validates the checkout, object bindings and digest for R2-backed diffs.
  const saved = await readLatestTurnDiff(env, store, admission.userId, diff.turnId);
  if (!saved?.diff || JSON.stringify(saved.diff) !== JSON.stringify(diff)) return null;
  if (!diff.patch && !diff.files.length && diff.startSnapshot.treeId === diff.terminalSnapshot.treeId) {
    const answer = finalAnswer(events);
    return answer?.trim() ? "No files changed.\n" + answer : null;
  }
  return safePatch(diff) ? "Saved change " + diff.terminalSnapshot.treeId + "\n" + diff.patch : null;
}
