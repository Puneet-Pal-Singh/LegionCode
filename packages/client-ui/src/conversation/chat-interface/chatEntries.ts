import type { Message } from "@ai-sdk/react";
import { buildConversationTurns, readCanonicalTurnId } from "@legioncode/sdk";
import type { LifecycleProjection } from "@legioncode/sdk";

/** Validated history-snapshot facts supplied by the host, never inferred from a window. */
export interface CanonicalConversationTurnBounds {
  readonly rootUserMessageId: string;
  readonly lastUserMessageId: string;
}
export type CanonicalConversationBounds = Readonly<Record<string, CanonicalConversationTurnBounds>>;

export type ChatInterfaceEntry =
  | {
      kind: "message";
      message: Message;
      projection?: LifecycleProjection;
      precedingActivity?: LifecycleProjection["items"];
      firstActivitySlice?: boolean;
      showSubagents?: boolean;
      editTargetTurnId?: string;
      editTargetTerminal?: boolean;
      editUnavailable?: boolean;
      historyStatus?: "revised" | "edited";
    }
  | {
      kind: "workflow";
      key: string;
      turnId: string;
      projection: LifecycleProjection;
      assistantMessage?: Message;
      processedAttachmentInput?: Message;
      activityStart?: number;
      showSubagents?: boolean;
      workflowHistory?: Extract<ChatInterfaceEntry, { kind: "workflow" }>[];
      historyStatus?: "revised" | "edited";
    };

type Transcript = ReturnType<typeof buildConversationTurns<Message>>;

// Grouping depends on the transcript and its host-supplied window, not the
// latest token. Neither the index nor its rows keep old snapshots alive.
const indexes = new WeakMap<Transcript, ReturnType<typeof indexTranscript>>();

function indexTranscript(
  conversationTurns: Transcript,
  canonicalBoundsByTurnId?: CanonicalConversationBounds,
) {
  const bounded = canonicalBoundsByTurnId !== undefined;
  const boundsByTurnId = new Map(Object.entries(canonicalBoundsByTurnId ?? {}));
  type ConversationTurn = (typeof conversationTurns)[number];
  const workflowAnchorByTurnId = new Map<string, ConversationTurn>();
  const rootPromptByTurnId = new Map<string, string>();
  const firstByTurnId = new Map<string, ConversationTurn>();
  const repeated = new Map<string, Message[]>();
  for (const turn of conversationTurns) {
    if (!turn.turnId) continue;
    const bounds = boundsByTurnId.get(turn.turnId);
    if (bounded) {
      if (bounds) rootPromptByTurnId.set(turn.turnId, bounds.rootUserMessageId);
      if (bounds && turn.userMessage?.id === bounds.lastUserMessageId) {
        workflowAnchorByTurnId.set(turn.turnId, turn);
      }
    } else if (turn.userMessage) {
      // Complete transcripts can derive their root; a bounded window cannot.
      if (!rootPromptByTurnId.has(turn.turnId)) {
        rootPromptByTurnId.set(turn.turnId, turn.userMessage.id);
      }
      workflowAnchorByTurnId.set(turn.turnId, turn);
    } else if (!workflowAnchorByTurnId.has(turn.turnId)) {
      workflowAnchorByTurnId.set(turn.turnId, turn);
    }
    const first = firstByTurnId.get(turn.turnId);
    if (!first) {
      firstByTurnId.set(turn.turnId, turn);
    } else {
      const assistants = repeated.get(turn.turnId) ?? [...(first.assistantMessages ?? [])];
      if (turn.assistantMessages) assistants.push(...turn.assistantMessages);
      repeated.set(turn.turnId, assistants);
    }
  }
  return { canonicalBoundsByTurnId, bounded, boundsByTurnId, workflowAnchorByTurnId,
    rootPromptByTurnId, firstByTurnId, repeated,
    plainRows: new WeakMap<ConversationTurn, ChatInterfaceEntry[]>(),
    splitRows: new WeakMap<LifecycleProjection, Map<ConversationTurn, ChatInterfaceEntry[]>>(),
    rows: new WeakMap<LifecycleProjection, ChatInterfaceEntry[]>() };
}

export function buildChatEntries(
  conversationTurns: Transcript,
  projectionsByTurnId: Readonly<Record<string, LifecycleProjection>> = {},
  activeTurnId?: string | null,
  canonicalBoundsByTurnId?: CanonicalConversationBounds,
): ChatInterfaceEntry[] {
  let index = indexes.get(conversationTurns);
  if (!index || index.canonicalBoundsByTurnId !== canonicalBoundsByTurnId) {
    index = indexTranscript(conversationTurns, canonicalBoundsByTurnId);
    indexes.set(conversationTurns, index);
  }
  const { bounded, boundsByTurnId, workflowAnchorByTurnId, rootPromptByTurnId,
    firstByTurnId, repeated, plainRows, splitRows, rows } = index;
  const entries: ChatInterfaceEntry[] = [];
  const emittedWorkflowTurnIds = new Set<string>();
  let hasBranches = false;
  for (const id in projectionsByTurnId) {
    const candidate = projectionsByTurnId[id];
    if (candidate?.continuationOfTurnId || candidate?.revisionOfTurnId) {
      hasBranches = true;
      break;
    }
  }
  // Split only the displayed activity. The entire projection remains available
  // to the single live indicator, final answer, approval and review owners.
  const offsets = new Map<string, number>();
  const anchored = new Set<string>();
  const entriesByTurn = hasBranches ? new Map<Transcript[number], ChatInterfaceEntry[]>() : null;
  for (const conversationTurn of conversationTurns) {
    const turnId = conversationTurn.turnId;
    const projection = turnId ? projectionsByTurnId[turnId] : undefined;
    const hasWorkflow = Boolean(turnId && projection && projection.lastSequence > 0 &&
      workflowAnchorByTurnId.has(turnId));
    // Each steer splits the same projection at a different sequence. Cache
    // all its slices together after one ordered pass over this transcript.
    const reusable = projection && turnId && projection.turnId === turnId ? projection : null;
    const split = reusable && (repeated.has(reusable.turnId) || Boolean(conversationTurn.steer));
    const cached = !projection ? plainRows.get(conversationTurn) : reusable &&
      (split ? splitRows.get(reusable)?.get(conversationTurn) : rows.get(reusable));
    if (cached) {
      if (hasWorkflow && turnId && workflowAnchorByTurnId.get(turnId) === conversationTurn) {
        emittedWorkflowTurnIds.add(turnId);
      }
      if (entriesByTurn) entriesByTurn.set(conversationTurn, cached);
      else entries.push(...cached);
      continue;
    }
    const turnEntries: ChatInterfaceEntry[] = [];
    if (conversationTurn.userMessage) {
      const boundary = conversationTurn.steer;
      const firstActivitySlice = turnId && !offsets.has(turnId);
      let showSubagents = false;
      let precedingActivity: LifecycleProjection["items"] | undefined;
      if (turnId && hasWorkflow && projection && boundary &&
          projection.runtimeAttempt?.threadId === boundary.threadId &&
          projection.runtimeAttempt.runAttemptId === boundary.runAttemptId) {
        const from = offsets.get(turnId) ?? 0;
        let to = from;
        while (to < projection.items.length && projection.items[to]!.sequence < boundary.acceptedSequence) to++;
        // Even a steer accepted before the first operation anchors the full-turn timer.
        precedingActivity = projection.items.slice(from, to);
        offsets.set(turnId, to);
        const start = projection.delegations?.[0]?.firstSequence ??
          (projection.nativeSubagentSpawnWorkerId
            ? projection.items.find(item => item.toolName === "subagent_spawn")?.sequence : undefined);
        if (!anchored.has(turnId) && start !== undefined && start < boundary.acceptedSequence) {
          anchored.add(turnId);
          showSubagents = true;
        }
      }
      turnEntries.push({
        kind: "message",
        message: conversationTurn.userMessage,
        ...(precedingActivity ? { precedingActivity, showSubagents, firstActivitySlice: Boolean(firstActivitySlice) } : {}),
        ...(projection ? { projection } : {}),
        ...(projection?.revisionOfTurnId ? { historyStatus: "edited" } : {}),
        ...(turnId && rootPromptByTurnId.get(turnId) !== conversationTurn.userMessage.id
          ? { editUnavailable: true } : {}),
      });
    }
    if (
      turnId &&
      projection &&
      projection.lastSequence > 0 &&
      workflowAnchorByTurnId.get(turnId) === conversationTurn &&
      !emittedWorkflowTurnIds.has(turnId)
    ) {
      const assistantMessage = representativeAssistant(
        repeated.get(turnId) ?? conversationTurn.assistantMessages ?? [],
      );
      // Anchor the image to this workflow's original prompt even when a
      // later steer moved the workflow below another user message.
      const root = firstByTurnId.get(turnId);
      const prompt = root?.userMessage;
      const processedAttachmentInput = prompt && !root.steer &&
        rootPromptByTurnId.get(turnId) === prompt.id && readCanonicalTurnId(prompt) === turnId &&
        projection.turnId === turnId && projection.terminal?.state === "completed" &&
        (projection.usage?.inputTokens ?? 0) > 0 &&
        (projection.usage?.requestEstimate?.attachmentTokens ?? 0) > 0 ? prompt : undefined;
      turnEntries.push({
        kind: "workflow",
        ...(processedAttachmentInput ? { processedAttachmentInput } : {}),
        key: `workflow:${turnId}`,
        turnId,
        projection,
        activityStart: offsets.get(turnId),
        showSubagents: !anchored.has(turnId),
        ...(assistantMessage ? { assistantMessage } : {}),
      });
      emittedWorkflowTurnIds.add(turnId);
    }
    for (const assistantMessage of conversationTurn.assistantMessages ?? []) {
      if (shouldIncludeAssistantMessage(assistantMessage, hasWorkflow ? projection : undefined)) {
        turnEntries.push({
          kind: "message",
          message: assistantMessage,
          ...(projection ? { projection } : {}),
        });
      }
    }
    if (reusable && split) {
      let slices = splitRows.get(reusable);
      if (!slices) {
        slices = new Map();
        splitRows.set(reusable, slices);
      }
      slices.set(conversationTurn, turnEntries);
    } else if (reusable) rows.set(reusable, turnEntries);
    else if (!projection) plainRows.set(conversationTurn, turnEntries);
    if (entriesByTurn) entriesByTurn.set(conversationTurn, turnEntries);
    else entries.push(...turnEntries);
  }
  const activeProjection = activeTurnId ? projectionsByTurnId[activeTurnId] : undefined;
  const finish = () => {
    if (!bounded && activeProjection && activeProjection.lastSequence > 0 &&
        !emittedWorkflowTurnIds.has(activeProjection.turnId)) {
      entries.push(createWorkflowEntry(activeProjection));
    }
    return entries;
  };
  if (!entriesByTurn) return finish();
  const continuationEntriesByPromptId = new Map<string, ChatInterfaceEntry[]>();
  const latestContinuationByPromptId = new Map<string, LifecycleProjection>();
  const revisedPromptIds = findRevisedPromptIds(
    firstByTurnId,
    projectionsByTurnId,
    boundsByTurnId,
    bounded,
  );
  for (const conversationTurn of conversationTurns) {
    const projection = conversationTurn.turnId
      ? projectionsByTurnId[conversationTurn.turnId]
      : undefined;
    if (!projection?.continuationOfTurnId || !projection.originalPromptId) {
      continue;
    }
    const continuation = continuationEntriesByPromptId.get(projection.originalPromptId) ?? [];
    continuation.push(...(entriesByTurn.get(conversationTurn) ?? []));
    continuationEntriesByPromptId.set(projection.originalPromptId, continuation);
    latestContinuationByPromptId.set(projection.originalPromptId, projection);
  }
  const activeTurnHasTranscript = activeTurnId && firstByTurnId.has(activeTurnId);
  if (
    activeProjection?.continuationOfTurnId &&
    activeProjection.originalPromptId &&
    !activeTurnHasTranscript
  ) {
    continuationEntriesByPromptId.set(activeProjection.originalPromptId, [
      ...(continuationEntriesByPromptId.get(
        activeProjection.originalPromptId,
      ) ?? []),
      ...(activeProjection.lastSequence > 0 && !bounded
        ? [createWorkflowEntry(activeProjection)]
        : []),
    ]);
    latestContinuationByPromptId.set(
      activeProjection.originalPromptId,
      activeProjection,
    );
    if (activeProjection.lastSequence > 0 && !bounded) {
      emittedWorkflowTurnIds.add(activeProjection.turnId);
    }
  }
  if (
    activeProjection?.continuationOfTurnId &&
    activeProjection.originalPromptId
  ) {
    latestContinuationByPromptId.set(
      activeProjection.originalPromptId,
      activeProjection,
    );
  }
  for (const conversationTurn of conversationTurns) {
    const projection = conversationTurn.turnId
      ? projectionsByTurnId[conversationTurn.turnId]
      : undefined;
    if (projection?.continuationOfTurnId) continue;
    const promptId =
      (conversationTurn.turnId
        ? rootPromptByTurnId.get(conversationTurn.turnId)
        : undefined) ?? (bounded ? undefined : conversationTurn.userMessage?.id);
    const original = entriesByTurn.get(conversationTurn) ?? [];
    const turnEntries = isTurnInRevisedBranch(projection?.originalPromptId ?? promptId, revisedPromptIds)
      ? original.map((entry) => ({ ...entry, historyStatus: "revised" as const }))
      : original;
    const latestContinuation = promptId
      ? latestContinuationByPromptId.get(promptId)
      : undefined;
    // Continuation rows and their latest projection are indexed together.
    // Most turns in an edited chat need no edit target or history grouping.
    if (!latestContinuation) {
      entries.push(...turnEntries);
      continue;
    }
    const continuationEntries = promptId
      ? continuationEntriesByPromptId.get(promptId)
      : undefined;
    const continuationAnchor = !conversationTurn.turnId ||
      workflowAnchorByTurnId.get(conversationTurn.turnId) === conversationTurn;
    const withEditTarget = (entry: ChatInterfaceEntry): ChatInterfaceEntry =>
      entry.kind === "message" &&
      entry.message.role === "user" && entry.message.id === promptId
        ? {
            ...entry,
            editTargetTurnId: latestContinuation.turnId,
            editTargetTerminal: Boolean(latestContinuation.terminal),
          }
        : entry;
    if (continuationEntries && continuationAnchor) {
      const allEntries = [...turnEntries, ...continuationEntries];
      const groupedEntries = groupWorkflowContinuations(
        allEntries,
        latestContinuation.turnId,
      );
      entries.push(
        ...groupedEntries.map((entry) => {
          const revisedEntry = markRevisedHistory(
            entry,
            promptId ?? latestContinuation.originalPromptId ?? "",
            revisedPromptIds,
          );
          return withEditTarget(revisedEntry);
        }),
      );
    } else {
      entries.push(...turnEntries.map(withEditTarget));
    }
    if (promptId && continuationAnchor) continuationEntriesByPromptId.delete(promptId);
  }
  for (const [promptId, remaining] of continuationEntriesByPromptId) {
    const latestContinuation = latestContinuationByPromptId.get(promptId);
    const groupedEntries = latestContinuation
      ? groupWorkflowContinuations(remaining, latestContinuation.turnId)
      : remaining;
    entries.push(
      ...groupedEntries.map((entry) =>
        markRevisedHistory(entry, promptId, revisedPromptIds),
      ),
    );
  }
  return finish();
}

function markRevisedHistory<T extends ChatInterfaceEntry>(
  entry: T,
  promptId: string,
  revisedPromptIds: ReadonlySet<string>,
): T {
  if (!revisedPromptIds.size) return entry;
  const revisedEntry = isTurnInRevisedBranch(
    entry.projection?.originalPromptId ?? promptId,
    revisedPromptIds,
  )
    ? { ...entry, historyStatus: "revised" as const }
    : entry;
  if (revisedEntry.kind !== "workflow" || !revisedEntry.workflowHistory) {
    return revisedEntry as T;
  }
  return {
    ...revisedEntry,
    workflowHistory: revisedEntry.workflowHistory.map((historicalEntry) =>
      markRevisedHistory(historicalEntry, promptId, revisedPromptIds),
    ),
  } as T;
}

function groupWorkflowContinuations(
  entries: ChatInterfaceEntry[],
  latestTurnId: string,
): ChatInterfaceEntry[] {
  const latestWorkflowExists = entries.some(
    (entry) => entry.kind === "workflow" && entry.turnId === latestTurnId,
  );
  if (!latestWorkflowExists) return entries;

  const workflowHistory = entries
    .filter(
      (entry): entry is Extract<ChatInterfaceEntry, { kind: "workflow" }> =>
        entry.kind === "workflow" && entry.turnId !== latestTurnId,
    )
    .map((entry, index) => ({
      entry,
      index,
      startedAt: Date.parse(entry.projection.startedAt ?? ""),
    }))
    .sort((left, right) => {
      const leftStart = Number.isNaN(left.startedAt)
        ? Number.POSITIVE_INFINITY
        : left.startedAt;
      const rightStart = Number.isNaN(right.startedAt)
        ? Number.POSITIVE_INFINITY
        : right.startedAt;
      return leftStart - rightStart || left.index - right.index;
    })
    .map(({ entry }) => entry);
  return entries
    .filter(
      (entry) => entry.kind !== "workflow" || entry.turnId === latestTurnId,
    )
    .map((entry) =>
      entry.kind === "workflow" ? { ...entry, workflowHistory } : entry,
    );
}

function findRevisedPromptIds(
  firstByTurnId: ReadonlyMap<string, Transcript[number]>,
  projectionsByTurnId: Readonly<Record<string, LifecycleProjection>>,
  boundsByTurnId: ReadonlyMap<string, CanonicalConversationTurnBounds>,
  bounded: boolean,
): Set<string> {
  const revisedPromptIds = new Set<string>();
  const roots = new Map<string, string | null>();
  for (const projection of Object.values(projectionsByTurnId)) {
    if (!projection.revisionOfTurnId) continue;
    const promptId = findLogicalPromptId(
      projection.revisionOfTurnId,
      firstByTurnId,
      projectionsByTurnId,
      boundsByTurnId,
      bounded,
      roots,
    );
    if (promptId) revisedPromptIds.add(promptId);
  }
  return revisedPromptIds;
}

function findLogicalPromptId(
  initialTurnId: string,
  firstByTurnId: ReadonlyMap<string, Transcript[number]>,
  projectionsByTurnId: Readonly<Record<string, LifecycleProjection>>,
  boundsByTurnId: ReadonlyMap<string, CanonicalConversationTurnBounds>,
  bounded: boolean,
  roots: Map<string, string | null>,
): string | null {
  const visited = new Set<string>();
  let currentTurnId: string | null = initialTurnId;
  let root: string | null = null;
  while (currentTurnId && !visited.has(currentTurnId)) {
    if (roots.has(currentTurnId)) {
      root = roots.get(currentTurnId) ?? null;
      break;
    }
    visited.add(currentTurnId);
    const targetProjection: LifecycleProjection | undefined =
      projectionsByTurnId[currentTurnId];
    if (
      targetProjection?.originalPromptId &&
      targetProjection.continuationOfTurnId
    ) {
      root = targetProjection.originalPromptId;
      break;
    }
    if (targetProjection?.revisionOfTurnId) {
      currentTurnId = targetProjection.revisionOfTurnId;
      continue;
    }
    const turn = firstByTurnId.get(currentTurnId);
    root = boundsByTurnId.get(currentTurnId)?.rootUserMessageId ??
      (bounded ? null : turn?.userMessage?.id ?? null);
    break;
  }
  // Share resolved ancestry only within this snapshot, including broken cycles.
  for (const id of visited) roots.set(id, root);
  return root;
}

function isTurnInRevisedBranch(
  rootPromptId: string | undefined,
  revisedPromptIds: ReadonlySet<string>,
): boolean {
  return Boolean(rootPromptId && revisedPromptIds.has(rootPromptId));
}

function createWorkflowEntry(
  projection: LifecycleProjection,
): ChatInterfaceEntry {
  return {
    kind: "workflow",
    key: `workflow:${projection.turnId}`,
    turnId: projection.turnId,
    projection,
  };
}

// During a cold open the saved transcript can beat workflow replay. Avoid
// painting commentary as standalone answers and moving the final answer
// down the page. Only fold progress with a matching saved final in this
// slice. Replay (or its error path) restores the full source transcript.
export function previewSavedAnswers(
  turns: Transcript,
  projections: Readonly<Record<string, LifecycleProjection>>,
  activeTurnId: string | undefined,
): Transcript {
  let result: Transcript | undefined;
  for (const [index, turn] of turns.entries()) {
    const messages = turn.assistantMessages;
    if (!turn.turnId || activeTurnId === turn.turnId || projections[turn.turnId] || !messages || messages.length < 2) continue;
    const final = representativeAssistant(messages);
    if (!final?.content.trim() || readMessageMetadata(final)?.phase !== "final_answer") continue;
    const attempt = savedAttempt(final);
    if (!attempt) continue;
    const visible = messages.filter(message => message.toolInvocations?.length ||
      readMessageMetadata(message)?.phase !== "commentary" || savedAttempt(message) !== attempt);
    if (visible.length === messages.length) continue;
    result ??= turns.slice();
    result[index] = { ...turn, assistantMessages: visible };
  }
  return result ?? turns;
}

function savedAttempt(message: Message) {
  const identity = readMessageMetadata(message)?.canonicalIdentity;
  return identity && typeof identity === "object" && "runAttemptId" in identity &&
    typeof identity.runAttemptId === "string" ? identity.runAttemptId : null;
}

function representativeAssistant(messages: Message[]): Message | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (readMessageMetadata(messages[i]!)?.phase === "final_answer") return messages[i];
  }
  return messages[messages.length - 1];
}

function shouldIncludeAssistantMessage(
  message: Message | undefined,
  projection?: LifecycleProjection,
): message is Message {
  if (!message || message.role !== "assistant") return false;
  return !isRepresentedByWorkflow(message, projection);
}

export function isRepresentedByWorkflow(
  message: Message,
  projection?: LifecycleProjection,
): boolean {
  if (!projection || readCanonicalTurnId(message) !== projection.turnId)
    return false;
  const metadata = readMessageMetadata(message);
  const itemId = metadata?.itemId;
  const phase = metadata?.phase;
  const messageContent = message.content.trim();
  if (!messageContent) return false;
  if (itemId === undefined || itemId === null) {
    const storedTerminalState = metadata?.terminalState;
    if (
      (phase !== "final_answer" && phase !== "commentary") ||
      projection.lastSequence <= 0 ||
      projection.terminal?.state !== "completed" ||
      (typeof storedTerminalState === "string" &&
        storedTerminalState !== "completed" &&
        storedTerminalState !== "completed_with_warnings")
    ) {
      return false;
    }
    if (phase === "commentary") {
      const renderedCommentary = projection.items
        .filter((item) => item.kind === "commentary")
        .map((item) => item.text)
        .join("")
        .trim();
      return renderedCommentary === messageContent;
    }
    const renderedFinalText =
      projection.assistantText || projection.terminal.content;
    return renderedFinalText.trim() === messageContent;
  }
  if (typeof itemId !== "string") return false;
  if (phase === "commentary") {
    // A transcript fetched mid-stream can outlive the preview it contained.
    const identity = metadata?.canonicalIdentity;
    const attempt = projection.runtimeAttempt;
    const sameAttempt = attempt && identity && typeof identity === "object" &&
      "threadId" in identity && identity.threadId === attempt.threadId &&
      "runAttemptId" in identity && identity.runAttemptId === attempt.runAttemptId;
    if (sameAttempt && projection.replacedPreviewIds?.some(id => id === itemId)) return true;
    return projection.items.some(
      (item) =>
        item.kind === "commentary" &&
        item.itemId === itemId &&
        (sameAttempt ? item.text.trim().startsWith(messageContent) : item.text.trim() === messageContent),
    );
  }
  if (phase !== "final_answer") return false;
  const item = projection.items.find(
    (candidate) =>
      candidate.kind === "assistant_message" && candidate.itemId === itemId,
  );
  if (!item || !item.text.trim().startsWith(messageContent)) return false;
  const renderedFinalText =
    projection.terminal?.state === "completed"
      ? projection.assistantText || projection.terminal.content
      : projection.assistantText;
  return renderedFinalText.includes(messageContent);
}

export function readMessageMetadata(message: Message): Record<string, unknown> | null {
  const data = (message as Message & { data?: unknown }).data;
  if (!data || typeof data !== "object") return null;
  const metadata = (data as Record<string, unknown>).metadata;
  return metadata && typeof metadata === "object" && !Array.isArray(metadata)
    ? (metadata as Record<string, unknown>)
    : null;
}
