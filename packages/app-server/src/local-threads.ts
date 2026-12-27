import type { LocalPersistence } from "@repo/event-store/local";
import { buildThreadTitlePreview, projectThreadEvents } from "@repo/persistence/local";
import { LocalThreadPinService } from "./local-thread-pins.js";
import { LocalThreadActivityConflictError } from "./local-thread-activity-error.js";
import { LocalThreadGeneratedTitleMetadata } from "./local-thread-generated-titles.js";
import { localChildThreadId, ThreadCreateParamsSchema, ThreadRenameParamsSchema } from "./protocol.js";
import {
  EVENT_SCHEMA_VERSION,
  ThreadIdSchema,
  ThreadSchema,
  ThreadTitleUpdatedPayloadSchema,
  UserIdSchema,
  createThreadId,
  type LocalWorkspaceGrant,
  type PlatformEvent,
  type Thread,
  type ThreadId,
  type TurnAdmission,
  type TurnId,
  type WorkspaceId,
} from "@repo/platform-protocol";

export const LOCAL_USER_ID = UserIdSchema.parse("usr_localdesktop");
export type LocalThreadServiceOptions = {
  events: LocalPersistence["events"];
  listProjects?: LocalPersistence["workspaceGrants"]["listProjects"];
  readRuntimeSummary?: LocalPersistence["turnAdmissions"]["readThreadSummary"];
  readActivity?: LocalPersistence["turnAdmissions"]["readThreadActivity"];
  appendActivityReview?: LocalPersistence["appendThreadActivityReview"];
  getWorkspace: (workspaceId?: WorkspaceId) => Promise<LocalWorkspaceGrant | null>;
};

export class LocalThreadService {
  private readonly listProjects: LocalThreadServiceOptions["listProjects"];
  private readonly eventStore: LocalThreadServiceOptions["events"];
  private readonly getWorkspace: LocalThreadServiceOptions["getWorkspace"];
  private readonly readRuntimeSummary: LocalThreadServiceOptions["readRuntimeSummary"];
  private readonly readActivity: LocalThreadServiceOptions["readActivity"];
  private readonly appendActivityReview: LocalThreadServiceOptions["appendActivityReview"];
  private readonly metadataMutations = new Map<ThreadId, Promise<void>>();
  private readonly pins: LocalThreadPinService;
  readonly generatedTitles: LocalThreadGeneratedTitleMetadata;

  constructor(options: LocalThreadServiceOptions) {
    this.eventStore = options.events;
    this.listProjects = options.listProjects;
    this.getWorkspace = options.getWorkspace;
    this.readRuntimeSummary = options.readRuntimeSummary;
    this.readActivity = options.readActivity;
    this.appendActivityReview = options.appendActivityReview;
    this.pins = new LocalThreadPinService({
      events: this.eventStore,
      serializeMetadataMutation: (threadId, mutation) => this.serializeSidebarMutation(
        threadId,
        (readThread) => mutation({ readThread }),
      ),
    });
    this.generatedTitles = new LocalThreadGeneratedTitleMetadata({
      events: this.eventStore,
      serializeMetadataMutation: (threadId, mutation) => this.serializeMetadataMutation(
        threadId,
        (workspace) => mutation({
          workspace,
          readThread: () => this.readAuthorizedThread(threadId, workspace),
          assertCurrent: () => this.assertWorkspaceCurrent(workspace),
        }),
      ),
      serializeRecoveryMutation: (threadId, workspaceId, mutation) => this.enqueueMetadataMutation(
        threadId, Promise.resolve(), () => mutation({
          readThread: async () => {
            const thread = await this.projectThread(threadId, workspaceId);
            if (thread.userId !== LOCAL_USER_ID) throw new LocalThreadNotFoundError();
            return thread;
          },
        }),
      ),
    });
  }

  /** Explicit startup metadata recovery; no filesystem grant or inference is acquired. */
  async recoverGeneratedTitleMetadata(readFirst: (threadId: ThreadId) => Promise<TurnAdmission | null>): Promise<void> {
    const threads = await this.listProjectMetadata();
    for (const thread of threads) {
      if (thread.titleSource === "preview" && thread.titleStatus === "pending")
        await this.generatedTitles.recover(thread, () => readFirst(thread.id));
    }
  }

  async list(): Promise<Thread[]> {
    const workspace = await this.requireWorkspace();
    const projections = await this.rebuildProjections(workspace.workspaceId);
    await this.assertWorkspaceCurrent(workspace);
    return projections
      .filter(({ workspaceId }) => workspaceId === workspace.workspaceId)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }

  /** Navigation projection only. Does not authorize history or files. */
  async listProjectMetadata(): Promise<Thread[]> {
    return (await this.rebuildProjections())
      .filter((thread) => thread.userId === LOCAL_USER_ID)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }

  async create(input: unknown): Promise<Thread> {
    const request = ThreadCreateParamsSchema.parse(input ?? {});
    const workspace = await this.requireWorkspace(request.expectedWorkspace?.workspaceId);
    if (request.expectedWorkspace && (
      request.expectedWorkspace.workspaceId !== workspace.workspaceId ||
      request.expectedWorkspace.grantedAt !== workspace.grantedAt
    )) throw new Error("The local workspace grant changed before Thread creation");
    const { title, child } = request;
    if (!child) return this.appendCreation(workspace, createThreadId(), title);

    // Serialize against parent archive and concurrent sends. Parentage comes
    // only from creation, never from a peer message or a generated title.
    const { parentThreadId } = child;
    return this.serializeMetadataMutation(parentThreadId, async parentWorkspace => {
      if (parentWorkspace.workspaceId !== workspace.workspaceId) throw new LocalThreadNotFoundError();
      const parent = await this.readAuthorizedThread(parentThreadId, workspace);
      if (parent.status !== "active" || parent.archivedAt || parent.parentThreadId) {
        throw new Error("Only an active top-level chat can start a local child.");
      }
      const id = localChildThreadId(child);
      const { events: [created] } = await this.eventStore.replay({
        scope: { scopeType: "thread", scopeId: id }, afterCursor: null, limit: 1,
      });
      if (!created) return this.appendCreation(workspace, id, title, parentThreadId);
      // Compare the original request even when the child has since been renamed.
      if (created.type !== "thread.created" || created.sequence !== 1 || created.threadId !== id ||
          created.workspaceId !== workspace.workspaceId || created.payload.thread.id !== id ||
          created.payload.thread.userId !== parent.userId || created.payload.thread.parentThreadId !== parentThreadId ||
          created.payload.thread.titleSource !== (title ? "user" : "none") ||
          created.payload.thread.title !== (title ?? "New local thread")) {
        throw new Error("Local child request conflicts with an existing chat.");
      }
      const saved = await this.readAuthorizedThread(id, workspace);
      if (saved.status !== "active" || saved.archivedAt) throw new LocalThreadNotFoundError();
      return saved;
    });
  }

  private async appendCreation(
    workspace: LocalWorkspaceGrant, id: ThreadId, title?: string, parentThreadId?: ThreadId,
  ): Promise<Thread> {
    const now = new Date().toISOString();
    const thread = ThreadSchema.parse({
      id,
      ...(parentThreadId ? { parentThreadId } : {}),
      userId: LOCAL_USER_ID,
      workspaceId: workspace.workspaceId,
      title: title ?? "New local thread",
      titleSource: title ? "user" : "none",
      titleVersion: 1,
      titleStatus: "ready",
      lastTerminalTurnId: null,
      status: "active",
      pinnedAt: null,
      archivedAt: null,
      activeRunId: null,
      activeLeafItemId: null,
      createdAt: now,
      updatedAt: now,
      lastEventSequence: 1,
    });
    await this.assertWorkspaceCurrent(workspace);
    await this.eventStore.append({
      threadId: thread.id,
      workspaceId: thread.workspaceId,
      runId: null,
      scopeType: "thread",
      scopeId: thread.id,
      type: "thread.created",
      payload: { thread },
      idempotencyKey: `thread-created:${thread.id}`,
      producer: { kind: "control_plane", id: "local-app-server" },
      schemaVersion: EVENT_SCHEMA_VERSION,
    });
    return await this.readAuthorizedThread(thread.id, workspace);
  }

  async get(threadId: string): Promise<Thread> {
    const id = ThreadIdSchema.parse(threadId);
    const workspace = await this.requireThreadWorkspace(id);
    return await this.readAuthorizedThread(id, workspace);
  }

  /** The creation event fixes read ownership. Recheck the physical grant
   * on each read without rebuilding metadata and runtime history. */
  async authorizeRead(threadId: ThreadId, previous?: Pick<LocalWorkspaceGrant, "workspaceId" | "grantedAt" | "repositoryIdentity">) {
    const workspace = await this.requireThreadWorkspace(threadId);
    if (previous && (previous.workspaceId !== workspace.workspaceId || previous.grantedAt !== workspace.grantedAt ||
        previous.repositoryIdentity !== workspace.repositoryIdentity)) throw new LocalThreadNotFoundError();
    return { id: threadId, userId: LOCAL_USER_ID, workspaceId: workspace.workspaceId,
      grantedAt: workspace.grantedAt, repositoryIdentity: workspace.repositoryIdentity };
  }

  rename(threadId: string, input: unknown): Promise<Thread> {
    const id = ThreadIdSchema.parse(threadId);
    return this.serializeSidebarMutation(id, readThread => this.renameCurrent(id, input, readThread));
  }

  /** First-message metadata shares the exact queue used by explicit renames. */
  previewFirstAdmission(
    admission: TurnAdmission,
    readFirstAdmission: () => Promise<TurnAdmission | null>,
  ): Promise<Thread> {
    return this.serializeMetadataMutation(admission.turn.threadId, async (workspace) => {
      const thread = await this.readAuthorizedThread(admission.turn.threadId, workspace);
      if (admission.run.workspaceId !== thread.workspaceId || admission.run.userId !== thread.userId ||
          admission.run.threadId !== thread.id) throw new LocalThreadNotFoundError();
      if (thread.titleSource !== "none" || thread.titleVersion !== 1) return thread;
      const first = await readFirstAdmission();
      if (!first || first.run.workspaceId !== thread.workspaceId || first.run.userId !== thread.userId ||
          first.run.threadId !== thread.id || first.turn.threadId !== thread.id ||
          first.turn.runId !== first.run.id || first.userMessage.type !== "user_message") {
        throw new Error("Initial Thread title requires its first durable user admission");
      }
      const title = buildThreadTitlePreview(
        typeof first.userMessage.content.text === "string" ? first.userMessage.content.text : "",
      );
      const titleVersion = thread.titleVersion + 1;
      const payload = ThreadTitleUpdatedPayloadSchema.parse({
        threadId: thread.id,
        firstMessageId: first.userMessage.id,
        title,
        titleVersion,
        source: "preview",
        titleStatus: "ready",
        timestamp: new Date().toISOString(),
      });
      await this.assertWorkspaceCurrent(workspace);
      await this.eventStore.append({
        threadId: thread.id,
        workspaceId: thread.workspaceId,
        runId: first.run.id,
        scopeType: "thread",
        scopeId: thread.id,
        type: "thread.title.updated",
        payload,
        idempotencyKey: `thread-title:${thread.id}:${first.userMessage.id}:preview:${titleVersion}`,
        producer: { kind: "control_plane", id: "local-app-server" },
        schemaVersion: EVENT_SCHEMA_VERSION,
      });
      return this.readAuthorizedThread(thread.id, workspace);
    });
  }

  pin(threadId: string): Promise<Thread> {
    return this.pins.pin(threadId);
  }

  unpin(threadId: string): Promise<Thread> {
    return this.pins.unpin(threadId);
  }

  private async renameCurrent(threadId: ThreadId, input: unknown, readThread: () => Promise<Thread>): Promise<Thread> {
    const thread = await readThread();
    const request = ThreadRenameParamsSchema.parse({
      ...(input && typeof input === "object" ? input : {}),
      threadId,
    });
    if (thread.title === request.title && thread.titleSource === "user") return thread;
    const titleVersion = thread.titleVersion + 1;
    const timestamp = new Date().toISOString();
    const payload = ThreadTitleUpdatedPayloadSchema.parse({
      threadId: thread.id,
      firstMessageId: null,
      title: request.title,
      titleVersion,
      source: "user",
      titleStatus: "ready",
      timestamp,
    });
    await this.eventStore.append({
      threadId: thread.id,
      workspaceId: thread.workspaceId,
      runId: null,
      scopeType: "thread",
      scopeId: thread.id,
      type: "thread.title.updated",
      payload,
      idempotencyKey: `thread-title:${thread.id}:${titleVersion}`,
      producer: { kind: "control_plane", id: "local-app-server" },
      schemaVersion: EVENT_SCHEMA_VERSION,
    });
    return await readThread();
  }

  async archive(threadId: string): Promise<Thread> {
    return await this.setArchived(threadId, true);
  }

  async unarchive(threadId: string): Promise<Thread> {
    return await this.setArchived(threadId, false);
  }

  setActivityReview(threadId: ThreadId, terminalTurnId: TurnId, settled: boolean): Promise<Thread> {
    return this.serializeSidebarMutation(threadId, async (readThread) => {
      const thread = await this.withSidebarActivity(await readThread());
      const activity = thread.activity;
      if (thread.status === "archived" || !activity || !("outcome" in activity) || activity.turnId !== terminalTurnId) {
        throw new LocalThreadActivityConflictError();
      }
      if ((thread.activityReview?.turnId === terminalTurnId) === settled) return thread;
      if (!this.appendActivityReview) throw new Error("Local chat activity reviews are unavailable.");
      if (!this.appendActivityReview({ threadId, userId: thread.userId, workspaceId: thread.workspaceId }, terminalTurnId, settled)) {
        throw new LocalThreadActivityConflictError();
      }
      return this.withSidebarActivity(await readThread());
    });
  }

  private async withSidebarActivity(thread: Thread): Promise<Thread> {
    const activity = await this.readActivity?.({
      threadId: thread.id, userId: thread.userId, workspaceId: thread.workspaceId,
    });
    return activity ? { ...thread, ...activity } : thread;
  }

  private setArchived(threadId: string, archived: boolean): Promise<Thread> {
    const id = ThreadIdSchema.parse(threadId);
    return this.serializeSidebarMutation(id, (readThread) => this.setArchivedCurrent(id, archived, readThread));
  }

  private async setArchivedCurrent(threadId: ThreadId, archived: boolean, readThread: () => Promise<Thread>): Promise<Thread> {
    const thread = await readThread();
    if ((thread.status === "archived") === archived) return thread;
    const timestamp = new Date().toISOString();
    const metadataEvents = await this.eventStore.listAll(threadId);
    const nextMetadataSequence = metadataEvents.reduce((last, event) =>
      event.scopeType === "thread" && event.scopeId === thread.id
        ? Math.max(last, event.sequence) : last, 0) + 1;
    const current = await readThread();
    const next = ThreadSchema.parse({
      ...current,
      status: archived ? "archived" : "active",
      archivedAt: archived ? timestamp : null,
      updatedAt: timestamp,
      lastEventSequence: nextMetadataSequence,
    });
    await this.eventStore.append({
      threadId: thread.id,
      workspaceId: thread.workspaceId,
      runId: null,
      scopeType: "thread",
      scopeId: thread.id,
      type: archived ? "thread.archived" : "thread.unarchived",
      payload: { thread: next },
      idempotencyKey: `thread-status:${thread.id}:${nextMetadataSequence}`,
      producer: { kind: "control_plane", id: "local-app-server" },
      schemaVersion: EVENT_SCHEMA_VERSION,
    });
    return readThread();
  }

  /** Pin and archive only organize saved local chats. The local creation
   * event and visible project record authorize these two metadata edits.
   * No folder access, runtime summary or grant selection is involved. */
  private serializeSidebarMutation<T>(
    id: ThreadId,
    mutation: (readThread: () => Promise<Thread>) => Promise<T>,
  ): Promise<T> {
    const listProjects = this.listProjects;
    // Hosts without retained navigation can only act on a current grant.
    if (!listProjects) {
      return this.serializeMetadataMutation(id, (workspace) => mutation(() => this.readAuthorizedThread(id, workspace)));
    }
    return this.enqueueMetadataMutation(id, this.threadWorkspaceId(id), (workspaceId) => mutation(async () => {
      const thread = await this.projectThreadMetadata(id, workspaceId);
      if (thread.userId !== LOCAL_USER_ID || !(await listProjects()).some(project => project.workspaceId === workspaceId))
        throw new LocalThreadNotFoundError();
      return thread;
    }));
  }

  /** Every existing-Thread metadata writer acquires this one service-owned queue. */
  private serializeMetadataMutation<T>(
    threadId: ThreadId,
    mutation: (workspace: LocalWorkspaceGrant) => Promise<T>,
  ): Promise<T> {
    // Capture at enqueue time: waiting actions must not adopt a replacement grant.
    return this.enqueueMetadataMutation(threadId, this.requireThreadWorkspace(threadId), async (workspace) => {
      await this.assertWorkspaceCurrent(workspace);
      return mutation(workspace);
    });
  }

  private enqueueMetadataMutation<T, TScope>(
    threadId: ThreadId,
    scope: Promise<TScope>,
    mutation: (scope: TScope) => Promise<T>,
  ): Promise<T> {
    const previous = this.metadataMutations.get(threadId) ?? Promise.resolve();
    const result = Promise.allSettled([previous, scope] as const).then(async ([, authorized]) => {
      if (authorized.status === "rejected") throw authorized.reason;
      return mutation(authorized.value);
    });
    // A failed action must not poison the next action or leave a rejected cleanup promise.
    const settled = result.then(() => undefined, () => undefined);
    this.metadataMutations.set(threadId, settled);
    void settled.then(() => {
      if (this.metadataMutations.get(threadId) === settled) this.metadataMutations.delete(threadId);
    });
    return result;
  }

  private async readAuthorizedThread(threadId: ThreadId, workspace: LocalWorkspaceGrant): Promise<Thread> {
    const thread = await this.projectThread(threadId, workspace.workspaceId);
    await this.assertWorkspaceCurrent(workspace);
    if (thread.userId !== LOCAL_USER_ID) throw new LocalThreadNotFoundError();
    return thread;
  }

  private async assertWorkspaceCurrent(expected: LocalWorkspaceGrant): Promise<void> {
    const current = await this.requireWorkspace(expected.workspaceId);
    if (current.workspaceId !== expected.workspaceId || current.grantedAt !== expected.grantedAt
      || current.repositoryIdentity !== expected.repositoryIdentity) {
      throw new Error("Local workspace grant changed during Thread metadata mutation");
    }
  }

  private async projectThread(threadId: ThreadId, workspaceId: WorkspaceId): Promise<Thread> {
    return this.withRuntimeSummary(await this.projectThreadMetadata(threadId, workspaceId));
  }

  private async projectThreadMetadata(threadId: ThreadId, workspaceId: WorkspaceId): Promise<Thread> {
    const allEvents = await this.eventStore.listAll(threadId);
    const events = allEvents
      .filter((event) => event.threadId === threadId)
      .map((event, index) => ({ event, projectionSequence: index + 1 }));
    const snapshot = projectThreadEvents(threadId, events);
    if (!snapshot || snapshot.thread.workspaceId !== workspaceId) {
      throw new LocalThreadNotFoundError();
    }
    return snapshot.thread;
  }

  private async withRuntimeSummary(thread: Thread): Promise<Thread> {
    const summary = await this.readRuntimeSummary?.({
      threadId: thread.id, userId: thread.userId, workspaceId: thread.workspaceId,
    });
    if (!summary) return thread;
    return ThreadSchema.parse({
      ...thread,
      lastTerminalTurnId: summary.lastTerminalTurnId ?? thread.lastTerminalTurnId,
      activity: summary.activity,
      activityContext: summary.activityContext,
      ...(summary.latestAdmissionRunId === thread.activeRunId
        ? { activeLeafItemId: summary.activeLeafItemId } : {}),
      updatedAt: Date.parse(summary.updatedAt) > Date.parse(thread.updatedAt)
        ? summary.updatedAt : thread.updatedAt,
    });
  }

  private async rebuildProjections(workspaceId?: WorkspaceId): Promise<Thread[]> {
    const events = await this.eventStore.listAll();
    const projections = await this.collectProjections(events, workspaceId);
    return projections;
  }

  private async collectProjections(events: readonly PlatformEvent[], workspaceId?: WorkspaceId): Promise<Thread[]> {
    const threadIds = new Set<ThreadId>();
    const grouped = new Map<ThreadId, { event: PlatformEvent; projectionSequence: number }[]>();
    for (const event of events) {
      if (event.type === "thread.created" && event.producer.id !== "local-subagent") threadIds.add(event.threadId);
      let inputs = grouped.get(event.threadId);
      if (!inputs) { inputs = []; grouped.set(event.threadId, inputs); }
      inputs.push({ event, projectionSequence: inputs.length + 1 });
    }
    const threads: Thread[] = [];
    for (const threadId of threadIds) {
      const snapshot = projectThreadEvents(threadId, grouped.get(threadId) ?? []);
      if (!snapshot || snapshot.thread.userId !== LOCAL_USER_ID ||
          (workspaceId !== undefined && snapshot.thread.workspaceId !== workspaceId)) continue;
      // Retained project navigation reads one activity transition. Full runtime
      // history remains scoped to the physically authorized project's list/get.
      if (workspaceId === undefined) {
        threads.push(await this.withSidebarActivity(snapshot.thread));
      } else {
        threads.push(await this.withRuntimeSummary(snapshot.thread));
      }
    }
    return threads;
  }

  private async threadWorkspaceId(threadId: ThreadId): Promise<WorkspaceId> {
    const { events: [created] } = await this.eventStore.replay({
      scope: { scopeType: "thread", scopeId: threadId }, afterCursor: null, limit: 1,
    });
    if (!created || created.type !== "thread.created" || created.sequence !== 1 ||
        created.scopeType !== "thread" || created.scopeId !== threadId || created.threadId !== threadId ||
        created.payload.thread.id !== threadId || created.payload.thread.workspaceId !== created.workspaceId ||
        created.payload.thread.userId !== LOCAL_USER_ID)
      throw new LocalThreadNotFoundError();
    return created.workspaceId;
  }

  private async requireThreadWorkspace(threadId: ThreadId): Promise<LocalWorkspaceGrant> {
    const workspaceId = await this.threadWorkspaceId(threadId);
    const workspace = await this.getWorkspace(workspaceId);
    if (!workspace || workspace.readiness !== "ready" || workspace.workspaceId !== workspaceId)
      throw new LocalThreadNotFoundError();
    return workspace;
  }

  private async requireWorkspace(workspaceId?: WorkspaceId): Promise<LocalWorkspaceGrant> {
    const workspace = await this.getWorkspace(workspaceId);
    if (!workspace || workspace.readiness !== "ready" || (workspaceId !== undefined && workspace.workspaceId !== workspaceId)) {
      throw new Error("A ready local workspace is required");
    }
    return workspace;
  }
}


export class LocalThreadNotFoundError extends Error {
  constructor() {
    super("Local thread was not found in the granted workspace");
    this.name = "LocalThreadNotFoundError";
  }
}
