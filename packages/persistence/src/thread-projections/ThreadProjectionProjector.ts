import {
  ThreadItemSchema,
  ThreadSchema,
  type PlatformEvent,
  type Thread,
  type ThreadId,
  type ThreadItem,
} from "@repo/platform-protocol";
import {
  THREAD_PROJECTION_VERSION,
  ThreadProjectionError,
  type ThreadProjectionEventInput,
  type ThreadProjectionSnapshot,
} from "./types.js";

interface ProjectionState {
  thread: Thread | null;
  itemsById: Map<string, ThreadItem>;
  lastCursor: ThreadProjectionSnapshot["lastCursor"] | null;
  lastProjectionSequence: number;
  lastTerminalTurnId: Thread["lastTerminalTurnId"];
  terminalActivity?: Thread["activity"];
}

export function projectThreadEvents(
  threadId: ThreadId,
  inputs: readonly ThreadProjectionEventInput[],
): ThreadProjectionSnapshot | null {
  const state: ProjectionState = {
    thread: null,
    itemsById: new Map(),
    lastCursor: null,
    lastProjectionSequence: 0,
    lastTerminalTurnId: null,
  };

  for (const input of inputs) {
    applyProjectionInput(state, threadId, input);
  }

  if (!state.thread) {
    return null;
  }

  return {
    thread: {
      ...state.thread,
      lastTerminalTurnId: state.lastTerminalTurnId,
      ...(state.terminalActivity ? { activity: state.terminalActivity } : {}),
    },
    items: [...state.itemsById.values()].sort(sortItems),
    lastCursor: requireLastCursor(state),
    projectionVersion: THREAD_PROJECTION_VERSION,
  };
}

function applyProjectionInput(
  state: ProjectionState,
  threadId: ThreadId,
  input: ThreadProjectionEventInput,
): void {
  validateProjectionInput(threadId, input, state.lastProjectionSequence + 1);
  state.lastCursor = input.event.cursor;
  state.lastProjectionSequence = input.projectionSequence;

  if (isThreadStateEvent(input.event)) {
    state.thread = projectThreadState(
      state.thread,
      input.event,
      input.projectionSequence,
    );
    return;
  }

  if (isThreadItemEvent(input.event)) {
    const item = projectThreadItem(input.event, input.projectionSequence);
    state.itemsById.set(item.id, item);
    state.thread = updateActiveLeafItem(state.thread, item);
  }

  if (isTerminalTurnEvent(input.event)) {
    const { turn } = input.event.payload;
    state.lastTerminalTurnId = turn.id;
    state.terminalActivity = {
      turnId: turn.id,
      finishedAt: turn.completedAt ?? input.event.createdAt,
      outcome: turn.status === "cancelled" ? "stopped" : input.event.type === "turn.failed" ? "failed" : "completed",
    };
  }
}

function validateProjectionInput(
  threadId: ThreadId,
  input: ThreadProjectionEventInput,
  expectedSequence: number,
): void {
  if (
    !Number.isSafeInteger(input.projectionSequence) ||
    input.projectionSequence < 1
  ) {
    throw new ThreadProjectionError(
      "invalid_projection_sequence",
      "Projection sequence must be a positive safe integer",
    );
  }
  if (input.projectionSequence !== expectedSequence) {
    throw new ThreadProjectionError(
      "invalid_projection_sequence",
      `Projection sequence must be ${expectedSequence}, received ${input.projectionSequence}`,
    );
  }
  if (input.event.threadId !== threadId) {
    throw new ThreadProjectionError(
      "event_thread_mismatch",
      "Projection event does not belong to the requested thread",
    );
  }
}

function isThreadStateEvent(
  event: PlatformEvent,
): event is Extract<PlatformEvent, { type: `thread.${string}` }> {
  return event.type.startsWith("thread.");
}

function isThreadItemEvent(
  event: PlatformEvent,
): event is Extract<PlatformEvent, { type: `item.${string}` }> {
  return event.type.startsWith("item.");
}

function isTerminalTurnEvent(
  event: PlatformEvent,
): event is Extract<PlatformEvent, { type: "turn.completed" | "turn.failed" }> {
  return event.type === "turn.completed" || event.type === "turn.failed";
}

function projectThreadState(
  current: Thread | null,
  event: Extract<PlatformEvent, { type: `thread.${string}` }>,
  projectionSequence: number,
): Thread {
  if (event.type === "thread.title.updated") {
    if (!current) {
      throw new ThreadProjectionError(
        "missing_thread_created",
        "Thread title updates require a prior thread.created event",
      );
    }

    return ThreadSchema.parse({
      ...current,
      title: event.payload.title,
      titleSource: event.payload.source,
      titleStatus: event.payload.titleStatus,
      titleVersion: event.payload.titleVersion,
      updatedAt: event.payload.timestamp,
      lastEventSequence: projectionSequence,
    });
  }

  if (event.type === "thread.created") {
    return ThreadSchema.parse({
      ...event.payload.thread,
      lastEventSequence: projectionSequence,
    });
  }
  if (!current) {
    throw new ThreadProjectionError(
      "missing_thread_created",
      "Thread metadata updates require a prior thread.created event",
    );
  }

  if (event.type === "thread.activity_review.updated") {
    const { terminalTurnId, settledAt } = event.payload;
    return ThreadSchema.parse({
      ...current,
      activityReview: settledAt ? { turnId: terminalTurnId, settledAt } : null,
      lastEventSequence: projectionSequence,
    });
  }

  const metadata = event.payload.thread;
  const ownedFields = event.type === "thread.pinned" || event.type === "thread.unpinned"
    ? { pinnedAt: metadata.pinnedAt }
    : { status: metadata.status, archivedAt: metadata.archivedAt };
  return ThreadSchema.parse({
    ...current,
    ...ownedFields,
    updatedAt: metadata.updatedAt,
    lastEventSequence: projectionSequence,
  });
}

function projectThreadItem(
  event: Extract<PlatformEvent, { type: `item.${string}` }>,
  projectionSequence: number,
): ThreadItem {
  return ThreadItemSchema.parse({
    ...event.payload.item,
    eventSequence: projectionSequence,
  });
}

function updateActiveLeafItem(
  thread: Thread | null,
  item: ThreadItem,
): Thread | null {
  if (!thread) {
    return null;
  }
  return ThreadSchema.parse({
    ...thread,
    activeRunId: item.runId ?? thread.activeRunId,
    activeLeafItemId: item.id,
    updatedAt: item.completedAt ?? item.createdAt,
    lastEventSequence: item.eventSequence,
  });
}

function requireLastCursor(
  state: ProjectionState,
): ThreadProjectionSnapshot["lastCursor"] {
  if (state.lastCursor === null) {
    throw new ThreadProjectionError(
      "missing_thread_created",
      "Thread projection has no cursor",
    );
  }
  return state.lastCursor;
}

function sortItems(left: ThreadItem, right: ThreadItem): number {
  return left.eventSequence - right.eventSequence;
}
