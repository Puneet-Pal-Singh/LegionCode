import { createContext } from "react";
import type { ComposerHandoff } from "../composerHandoff.js";
import {
  AppServerClientError, captureReviewedSubmission,
  HostedWriterError, launchHostedWriter, type HarnessTeamTarget,
  type AppServerClient, type HarnessTeamCommand, type HarnessTeamRun,
  type HarnessTeamSnapshot, type HarnessTeamDetail, type HarnessTeamScope,
} from "@legioncode/sdk";
import { MAX_TEAM_PAGE_SIZE, MAX_HARNESS_TEAM_RUNS, type HarnessStatusRequest } from "@repo/platform-protocol";
import { matchesTeamReceipt } from "./teamReceipt.js";
import { confirmedReview, readReview, removeReview, saveReview, type PendingReview } from "./pendingReview.js";

export type WriterJob = {
  prompt: string;
  target: HarnessTeamTarget | { harness: "native"; providerId: string; credentialId: string; admissionId: string; modelId: string; label: string };
};
type Assignment = WriterJob & { childSessionId: string; branch?: string; environmentId: string };
export function matchingAssignment(task: WriterTask) {
  const saved = task.assignment;
  return saved && saved.key === task.key && saved.job.prompt === task.prompt.trim() ? saved.job : undefined;
}
export type WriterTask = { key: string; prompt: string; assignment?: { key: string; job: Assignment } };
type WriterDraft = { tasks: WriterTask[]; unconfirmed: boolean };
type Batch = Promise<{ failures: string[]; tasks: WriterTask[] }>;
export type ReviewSource = { source: string; name: string; detail: string };
type TeamComposer = ComposerHandoff & { startBuild?: (sources: ReviewSource[], original: string) => void };

export type TeamRequest = Extract<HarnessTeamCommand, { type: "start" }>;
export type TeamOwner = { client: AppServerClient; workspaceId: HarnessStatusRequest["workspaceId"]; sessionId: string };
export const TeamHost = createContext<TeamSession | null>(null);
export function isWorking(run: HarnessTeamRun) {
  return run.children.some(child => child.state === "running" || child.state === "queued");
}

interface TeamState {
  runs: readonly HarnessTeamRun[];
  status: "loading" | "ready" | "offline";
  scope?: HarnessStatusRequest & { sessionId: string };
  pending: number;
  launching?: boolean;
  writersStale?: boolean;
  restoredWriters?: boolean;
  writerDraft?: WriterDraft;
  notice?: string;
  waiting?: { cancelled?: boolean; receipt?: ReturnType<typeof captureReviewedSubmission>; saved?: PendingReview };
  uncertain?: Exclude<HarnessTeamCommand, { type: "stop" }>;
  resumable?: boolean;
}

const initial: TeamState = { runs: [], status: "loading", pending: 0 };
// Navigation can disconnect the parent while a child is awaiting its receipt.
type Delivery = Pick<TeamState, "uncertain"> & {
  receipt?: ReturnType<typeof captureReviewedSubmission>;
  environmentId: HarnessStatusRequest["environmentId"];
};
type Saved = { draft?: WriterDraft; batch?: Batch; delivery?: Delivery };
const drafts = new WeakMap<AppServerClient, Map<string, Saved>>();

/** A transport loss only schedules reads. Only explicitly approved Send and
 * review requests are journaled, never builder envelopes or credentials. */
export class TeamSession {
  private state = initial;
  private readonly listeners = new Set<() => void>();
  private timer?: ReturnType<typeof setTimeout>;
  private generation = 0;
  private readVersion = 0;
  private details = new Map<string, HarnessTeamDetail["runs"][number]>();
  private failedReads = 0;
  private readController?: AbortController;
  private batch?: Batch;
  private restoring?: Delivery;
  private review?: PendingReview;
  private retryRead = false;
  private inFlight?: TeamState["uncertain"];
  private writerController?: AbortController;
  private readonly sending = new Set<string>();
  private readonly composers = new Set<() => TeamComposer | undefined>();
  constructor(readonly owner: TeamOwner) {}

  attachComposer(snapshot: () => TeamComposer | undefined) {
    this.composers.add(snapshot);
    return () => { this.composers.delete(snapshot); };
  }

  prepareBuild(request: string, sources: ReviewSource[], original: string) {
    const drafts = Array.from(this.composers, snapshot => snapshot()).filter(draft => draft !== undefined);
    const target = drafts.length === 1 ? drafts[0] : undefined;
    if (!target?.startBuild || target.text.trim()) {
      this.update({ notice: "Open this chat in Build mode with an empty draft to choose a builder." });
    } else if (!target.append(request)) {
      this.update({ notice: "The reviews don’t fit in one request. Choose individual replies instead." });
    } else {
      this.update({ notice: undefined });
      target.startBuild(sources, original);
    }
  }

  insert(quote: string) {
    const drafts = Array.from(this.composers, snapshot => snapshot()).filter(draft => draft !== undefined);
    if (drafts.length !== 1 || !drafts[0]?.append(quote)) {
      this.update({ notice: "Couldn’t insert the full reply. Check the draft or copy a shorter excerpt." });
    }
  }

  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => { this.listeners.delete(notify); };
  };
  snapshot = () => this.state;
  private update(change: Partial<TeamState>) {
    this.state = { ...this.state, ...change };
    for (const notify of this.listeners) notify();
  }
  connect = () => {
    const generation = ++this.generation;
    const { client, workspaceId, sessionId } = this.owner;
    const key = JSON.stringify([workspaceId, sessionId]);
    const saved = drafts.get(client)?.get(key);
    if (saved) {
      drafts.get(client)?.delete(key);
      this.restoring = saved.delivery;
      this.update({ writerDraft: saved.draft, launching: !!saved.batch });
      if (saved.batch) void this.settleWriters(saved.batch, true);
    }
    void this.refresh();
    window.addEventListener("focus", this.refresh);
    window.addEventListener("online", this.refresh);
    return () => {
      window.removeEventListener("focus", this.refresh);
      window.removeEventListener("online", this.refresh);
      if (generation !== this.generation) return;
      ++this.generation;
      clearTimeout(this.timer);
      this.readController?.abort();
      this.sending.clear();
      const { writerDraft, waiting, scope } = this.state;
      const pending = this.inFlight ?? this.state.uncertain;
      // Scheduled reviews must pass durable owner and admission checks on every mount.
      const uncertain = pending?.type === "start" && pending.sourceTurnId ? undefined : pending;
      this.review = undefined;
      const delivery = this.restoring ?? (scope && (waiting?.receipt || uncertain)
        ? { environmentId: scope.environmentId, receipt: waiting?.receipt, uncertain } : undefined);
      if (writerDraft || delivery) {
        const saved = drafts.get(client) ?? new Map<string, Saved>();
        saved.set(key, { draft: writerDraft, batch: this.batch, delivery });
        drafts.set(client, saved);
      }
      this.restoring = undefined;
      this.inFlight = undefined;
      this.batch = undefined;
      this.writerController?.abort();
      this.failedReads = 0;
      this.details.clear();
      this.state = initial;
    };
  };
  private schedule() {
    clearTimeout(this.timer);
    if (this.state.status === "offline") {
      this.timer = setTimeout(this.refresh, Math.min(60_000, 8000 * 2 ** Math.max(0, this.failedReads - 1)));
    } else if (this.state.pending || (this.state.uncertain && !this.state.resumable) ||
        this.state.runs.some(run => isWorking(run) || run.execution?.delivery === "pending")) {
      this.timer = setTimeout(this.refresh, 2000);
    }
  }
  // The existing conversation renders complete receipts, including questions,
  // replies and retries. Never publish a partial page or a mix of revisions.
  private async readRuns(scope: HarnessTeamScope, signal: AbortSignal) {
    const { client } = this.owner;
    if (!client.readHarnessTeamSnapshot || !client.readHarnessTeamDetail) {
      if (!client.readHarnessTeam) throw new Error("Team history unavailable");
      const { runs } = await client.readHarnessTeam({ ...scope, includeExecution: true }, signal);
      return { runs, details: new Map<string, HarnessTeamDetail["runs"][number]>() };
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      let cursor: HarnessTeamSnapshot["nextCursor"];
      const summaries: HarnessTeamSnapshot["runs"] = [];
      let resets = 0;
      do {
        const page: HarnessTeamSnapshot = await client.readHarnessTeamSnapshot({
          ...scope, view: "snapshot", cursor,
        }, signal);
        if (page.reset) {
          if (++resets > 1) throw new Error("Team history keeps changing");
          summaries.length = 0;
        }
        summaries.push(...page.runs);
        if (summaries.length > MAX_HARNESS_TEAM_RUNS || (page.nextCursor && !page.runs.length))
          throw new Error("Invalid team page");
        cursor = page.nextCursor;
      } while (cursor);

      const details = new Map(this.details);
      const missing = summaries.filter(item => details.get(item.id)?.revision !== item.revision);
      for (let i = 0; i < missing.length; i += MAX_TEAM_PAGE_SIZE) {
        const runIds = missing.slice(i, i + MAX_TEAM_PAGE_SIZE).map(item => item.id);
        const result = await client.readHarnessTeamDetail({ ...scope, view: "detail", runIds }, signal);
        for (const item of result.runs) details.set(item.run.id, item);
      }
      if (summaries.some(item => details.get(item.id)?.revision !== item.revision)) continue;
      const runs = summaries.map(item => details.get(item.id)!.run);
      return { runs, details };
    }
    throw new Error("Team changed during detail read");
  }

  refresh = async () => {
    clearTimeout(this.timer);
    const { client, workspaceId, sessionId } = this.owner;
    const generation = this.generation;
    const version = ++this.readVersion;
    this.readController?.abort();
    const controller = this.readController = new AbortController();
    try {
      const handshake = this.state.scope ?? await client.initialize();
      if (generation !== this.generation || version !== this.readVersion) return;
      if (("environment" in handshake && handshake.environment !== "hosted") ||
          !handshake.environmentId || !client.commandHarnessTeam) throw new Error();
      const scope = this.state.scope ?? { workspaceId, sessionId, environmentId: handshake.environmentId };
      const { runs, details } = await this.readRuns(scope, controller.signal);
      if (generation !== this.generation || version !== this.readVersion) return;
      const checkWriters = !this.state.scope && !this.state.writerDraft && !this.batch;
      const saved = this.restoring;
      const delivery = saved?.environmentId === scope.environmentId ? saved : undefined;
      let uncertain = delivery?.uncertain ?? this.state.uncertain;
      let resumable = this.state.resumable;
      const recover = this.retryRead || !this.state.scope || (this.state.waiting && !this.state.waiting.receipt);
      let recovery: Partial<TeamState> = {};
      if (recover && !uncertain && !this.state.waiting?.receipt && !this.inFlight) {
        // A navigation can finish before the original reservation was stored.
        if (delivery?.receipt) await delivery.receipt;
        if (generation !== this.generation || version !== this.readVersion) return;
        try {
          const review = await readReview(client, scope);
          const found = review && runs.some(run => matchesTeamReceipt(review.command, run));
          const confirmed = review && !found && await confirmedReview(client, review, controller.signal);
          if (generation !== this.generation || version !== this.readVersion) return;
          this.retryRead = false;
          this.review = review;
          if (review && (found || confirmed)) {
            uncertain = review.command;
            resumable = true;
          }
          recovery = { waiting: review && !uncertain ? { saved: review } : undefined,
            notice: review && !uncertain ? "Couldn’t verify the original chat turn. Refresh or cancel reviews." : undefined };
        } catch {
          if (generation !== this.generation || version !== this.readVersion) return;
          this.retryRead = true;
          recovery = { notice: "Couldn’t check saved reviews. Refresh before scheduling another review." };
        }
      }
      this.restoring = undefined;
      this.failedReads = 0;
      this.details = details;
      const found = uncertain && runs.some(run => matchesTeamReceipt(uncertain, run));
      this.update({ scope, runs, status: "ready", ...recovery,
        ...(saved && !delivery ? { notice: "The environment changed. No review was resumed." } : {}),
        ...(found ? { uncertain: undefined, notice: undefined, resumable: false } :
          { uncertain, resumable }),
      });
      if (found && uncertain) this.clearReview(uncertain);
      if (checkWriters) {
        const live = () => generation === this.generation && !controller.signal.aborted &&
          !this.state.writerDraft && !this.batch;
        void launchHostedWriter.recover(client, {
          workspaceId, parentSessionId: sessionId, environmentId: scope.environmentId,
        }, controller.signal).then(results => {
          if (live() && results.length) this.update({ restoredWriters: true });
        }).catch(() => {
          if (live() && !this.state.notice)
            this.update({ notice: "Couldn’t verify previous writers. Check their chats before launching more." });
        });
      }
    } catch {
      if (generation !== this.generation || version !== this.readVersion) return;
      this.failedReads = Math.min(4, this.failedReads + 1);
      this.update({ status: "offline" });
    }
    this.schedule();
  };

  editWriters(tasks: WriterTask[]) {
    if (!this.state.launching) this.update({ writerDraft: { tasks, unconfirmed: false } });
  }

  async launch(jobs: WriterJob[], refresh: () => Promise<void>, branch?: string) {
    const { scope, status, launching, writerDraft: draft } = this.state;
    if (!scope || !draft || launching || status !== "ready" ||
        !jobs.length || jobs.length > 4 || jobs.length !== draft.tasks.length) return;
    const generation = this.generation;
    const controller = this.writerController = new AbortController();
    const tasks = jobs.map((job, index) => {
      const task = draft.tasks[index]!;
      const assignment = matchingAssignment(task) ?? {
        ...job, childSessionId: crypto.randomUUID(), environmentId: scope.environmentId, branch,
      };
      return { ...task, assignment: { key: task.key, job: assignment } };
    });
    if (tasks.some(({ assignment: { job: assignment }, prompt }, i) => assignment.environmentId !== scope.environmentId ||
        assignment.prompt !== prompt.trim() || JSON.stringify(assignment.target) !== JSON.stringify(jobs[i]!.target))) {
      this.update({ notice: "The writer assignment changed. Review the remaining tasks." });
      return;
    }
    const batch = Promise.allSettled(tasks.map(({ assignment }) => launchHostedWriter(this.owner.client, {
      ...assignment.job, parentSessionId: this.owner.sessionId, workspaceId: this.owner.workspaceId,
    }, controller.signal))).then(results => ({
      failures: results.flatMap((result, index) => result.status === "rejected"
        ? ["Task " + (index + 1) + " · " + (result.reason instanceof HostedWriterError
          ? result.reason.message : "Check child chats before starting again.")] : []),
      tasks: tasks.filter((_, i) => results[i]?.status === "rejected"),
    }));
    this.batch = batch;
    this.update({ launching: true, writerDraft: { tasks, unconfirmed: true }, notice: undefined });
    const failures = await this.settleWriters(batch);
    if (generation !== this.generation) return;
    void this.refreshWriters(refresh);
    return failures;
  }

  private async settleWriters(batch: Batch, restored = false) {
    this.batch = batch;
    const generation = this.generation;
    const { tasks, failures } = await batch;
    if (generation !== this.generation || this.batch !== batch) return;
    this.batch = undefined;
    this.update({ launching: false, restoredWriters: restored,
      writerDraft: tasks.length ? { tasks, unconfirmed: true } : undefined,
      notice: failures.length ? failures.join(" ") : undefined });
    return failures;
  }

  async refreshWriters(reload: () => Promise<void>) {
    const generation = this.generation;
    if (this.state.restoredWriters) this.update({ restoredWriters: false });
    let stale = false;
    try { await reload(); } catch { stale = true; }
    if (generation === this.generation) this.update({ writersStale: stale });
  }

  command = async (command: HarnessTeamCommand) => {
    const { scope, waiting, pending, uncertain } = this.state;
    const send = this.owner.client.commandHarnessTeam;
    const key = JSON.stringify([command.type, command.runId, "childId" in command ? command.childId : ""]);
    if (!scope || !send || this.sending.has(key)) return false;
    if (command.type !== "stop" && this.state.status !== "ready") return false;
    if (command.type !== "stop" && this.state.runs.some(run => matchesTeamReceipt(command, run))) {
      this.clearReview(command);
      return true;
    }
    if (command.type !== "stop" && (waiting || pending || (uncertain && command !== uncertain) || this.state.runs.some(isWorking))) return false;
    const generation = this.generation;
    ++this.readVersion;
    this.sending.add(key);
    if (command.type !== "stop") this.inFlight = command;
    this.update({ pending: this.sending.size, notice: undefined,
      ...(command === uncertain ? { resumable: false } : {}) });
    this.schedule();
    try {
      if (command.type === "start" && command.sourceTurnId) {
        const review = await readReview(this.owner.client, scope);
        if (!review || this.review?.command !== command || JSON.stringify(review) !== JSON.stringify(this.review) ||
            !await confirmedReview(this.owner.client, review))
          throw new Error("Review admission changed.");
        if (generation !== this.generation || this.review?.command !== command) return false;
      }
      const { runs } = await send({ ...scope, command });
      if (generation !== this.generation) return false;
      if (!runs.some(run => matchesTeamReceipt(command, run))) throw new Error();
      this.clearReview(command);
      ++this.readVersion;
      this.update({ runs, status: "ready", ...(command === uncertain ? { uncertain: undefined } : {}) });
      return true;
    } catch (error) {
      if (generation !== this.generation) return false;
      if (error instanceof AppServerClientError && error.code === "server_error" &&
          ["conflict", "unauthorized", "forbidden", "not_found", "invalid_request"].includes(error.serverCode ?? "")) {
        if (command.type === "start" && command.sourceTurnId) {
          this.update({ uncertain: command, resumable: true,
            notice: "The review was declined. Check the original turn and accounts, or cancel reviews." });
          return false;
        }
        this.update({ ...(command === uncertain ? { uncertain: undefined } : {}),
          notice: error.serverCode === "conflict" ? error.message :
          "The request was declined. Check this workspace and the selected accounts." });
        return false;
      }
      this.update({ notice: "Delivery could not be confirmed. Check the saved run before trying again.",
        ...(command.type === "stop" ? {} : { uncertain: command, resumable: command.type === "start" && !!command.sourceTurnId }) });
      return false;
    } finally {
      if (generation === this.generation) {
        if (this.inFlight === command) this.inFlight = undefined;
        this.sending.delete(key);
        this.update({ pending: this.sending.size });
        void this.refresh();
      }
    }
  };

  dismiss = () => {
    if (!this.state.uncertain) this.update({ notice: undefined });
    this.schedule();
  };
  resend = () => {
    const request = this.state.uncertain;
    if (request) void this.command(request);
  };
  private clearReview(command: HarnessTeamCommand) {
    const review = this.review;
    if (!review || review.command !== command) return;
    this.review = undefined;
    const generation = this.generation;
    void removeReview(review).catch(() => {
      if (generation !== this.generation) return;
      this.retryRead = true;
      this.update({ notice: "Couldn’t clear the saved review. Refresh this chat to check it." });
    });
  }

  cancelReview = () => {
    const { waiting, resumable, uncertain } = this.state;
    if (!waiting && !resumable) return;
    ++this.readVersion;
    if (waiting) waiting.cancelled = true;
    const command = waiting?.saved?.command ?? uncertain;
    if (command) this.clearReview(command);
    this.update({ waiting: undefined, uncertain: undefined, resumable: false, notice: undefined });
    this.schedule();
  };

  async afterChat(request: TeamRequest, submit: () => Promise<boolean | void>) {
    const { scope, status } = this.state;
    if (status !== "ready" || !scope || !this.owner.client.commandHarnessTeam ||
        this.state.runs.some(run => run.id === request.runId)) return;
    if (this.state.waiting || this.state.pending || this.state.uncertain || this.state.runs.some(isWorking)) return;
    ++this.readVersion;
    this.retryRead = false;
    const generation = this.generation;
    const waiting: NonNullable<TeamState["waiting"]> = {};
    this.update({ waiting, notice: undefined });
    let cleanupFailed = false;
    waiting.receipt = captureReviewedSubmission(this.owner.sessionId, request.prompt, submit, async turn => {
      if (waiting.cancelled) return false;
      const saved = await saveReview(this.owner.client, scope, request, turn);
      if (waiting.cancelled) {
        await removeReview(saved);
        return false;
      }
      waiting.saved = saved;
      if (generation === this.generation) this.review = saved;
      return true;
    }, async () => {
      // A remounted session awaits this receipt before reading the journal.
      waiting.cancelled = true;
      if (waiting.saved) {
        try {
          await removeReview(waiting.saved);
        } catch {
          cleanupFailed = true;
        }
      }
    }).catch(() => null);
    const turn = await waiting.receipt;
    if (generation !== this.generation || this.snapshot().waiting !== waiting) return;
    if (waiting.cancelled) {
      this.review = undefined;
      this.update({ waiting: undefined, notice: cleanupFailed
        ? "Couldn’t clear the saved review. Refresh this chat and cancel reviews." : undefined });
      return;
    }
    const command = waiting.saved?.command;
    if (!turn || !command || turn.turnId !== command.sourceTurnId ||
        turn.runAttemptId !== command.sourceAttempt?.runAttemptId || turn.threadId !== command.sourceAttempt.threadId) {
      this.retryRead = true;
      this.update({ waiting: command ? { saved: waiting.saved } : undefined,
        notice: "Couldn’t confirm the chat and review request. Check this chat before retrying." });
      if (command) void this.refresh();
      return;
    }
    this.update({ waiting: undefined });
    if (this.state.status !== "ready" || this.state.runs.some(isWorking)) {
      this.update({ uncertain: command, resumable: true });
      return;
    }
    await this.command(command);
  }
}
