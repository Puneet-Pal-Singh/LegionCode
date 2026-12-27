import { createContext } from "react";
import type { ComposerHandoff } from "../composerHandoff.js";
import {
  AppServerClientError, captureReviewedSubmission, workspaceIdFromExternalId,
  HostedWriterError, launchHostedWriter, type HarnessTeamTarget,
  type AppServerClient, type HarnessTeamCommand, type HarnessTeamRun,
} from "@legioncode/sdk";
import type { HarnessStatusRequest } from "@repo/platform-protocol";
import { matchesTeamReceipt } from "./teamReceipt.js";
import { scheduledReview } from "./reviewSource.js";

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
  waiting?: { request: TeamRequest; receipt: ReturnType<typeof captureReviewedSubmission> };
  uncertain?: Exclude<HarnessTeamCommand, { type: "stop" }>;
  resumable?: boolean;
}

const initial: TeamState = { runs: [], status: "loading", pending: 0 };
// Navigation can disconnect the parent while a child is awaiting its receipt.
type Delivery = Pick<TeamState, "waiting" | "uncertain" | "resumable"> & { environmentId: HarnessStatusRequest["environmentId"] };
type Saved = { draft?: WriterDraft; batch?: Batch; delivery?: Delivery };
const drafts = new WeakMap<AppServerClient, Map<string, Saved>>();

/** Session-scoped projection of server receipts. No generated text or credentials
 * are copied to browser storage. A transport loss only schedules reads. */
export class TeamSession {
  private state = initial;
  private readonly listeners = new Set<() => void>();
  private timer?: ReturnType<typeof setTimeout>;
  private generation = 0;
  private readVersion = 0;
  private failedReads = 0;
  private readController?: AbortController;
  private batch?: Batch;
  private restoring?: Delivery;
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
      const uncertain = this.inFlight ?? this.state.uncertain;
      const delivery = this.restoring ?? (scope && (waiting || uncertain)
        ? { environmentId: scope.environmentId, waiting, uncertain, resumable: this.state.resumable } : undefined);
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
      this.state = initial;
    };
  };
  private schedule() {
    clearTimeout(this.timer);
    if (this.state.status === "offline") {
      this.timer = setTimeout(this.refresh, Math.min(60_000, 8000 * 2 ** Math.max(0, this.failedReads - 1)));
    } else if (this.state.pending || (this.state.uncertain && !this.state.resumable) || this.state.runs.some(isWorking)) {
      this.timer = setTimeout(this.refresh, 2000);
    }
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
          !handshake.environmentId || !client.readHarnessTeam || !client.commandHarnessTeam) throw new Error();
      const scope = this.state.scope ?? { workspaceId, sessionId, environmentId: handshake.environmentId };
      const { runs } = await client.readHarnessTeam(scope, controller.signal);
      if (generation !== this.generation || version !== this.readVersion) return;
      const saved = this.restoring;
      this.restoring = undefined;
      const delivery = saved?.environmentId === scope.environmentId ? saved : undefined;
      const uncertain = delivery?.uncertain ?? this.state.uncertain;
      this.failedReads = 0;
      const found = uncertain && runs.some(run => matchesTeamReceipt(uncertain, run));
      this.update({ scope, runs, status: "ready",
        ...(saved && !delivery ? { notice: "The environment changed. No review was resumed." } : {}),
        ...(delivery?.waiting ? { waiting: delivery.waiting } : {}),
        ...(found ? { uncertain: undefined, notice: undefined, resumable: false } :
          { uncertain, resumable: delivery?.resumable ?? this.state.resumable }),
      });
      if (delivery?.waiting) void this.finishReview(delivery.waiting, true);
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
    if (command.type !== "stop" && this.state.runs.some(run => matchesTeamReceipt(command, run))) return true;
    if (command.type !== "stop" && (waiting || pending || (uncertain && command !== uncertain) || this.state.runs.some(isWorking))) return false;
    const generation = this.generation;
    this.sending.add(key);
    if (command.type !== "stop") this.inFlight = command;
    this.update({ pending: this.sending.size, notice: undefined,
      ...(command === uncertain ? { resumable: false } : {}) });
    this.schedule();
    try {
      const { runs } = await send({ ...scope, command });
      if (generation !== this.generation) return false;
      if (!runs.some(run => matchesTeamReceipt(command, run))) throw new Error();
      ++this.readVersion;
      this.update({ runs, status: "ready", ...(command === uncertain ? { uncertain: undefined } : {}) });
      return true;
    } catch (error) {
      if (generation !== this.generation) return false;
      if (error instanceof AppServerClientError && error.code === "server_error" &&
          ["conflict", "unauthorized", "forbidden", "not_found", "invalid_request"].includes(error.serverCode ?? "")) {
        this.update({ ...(command === uncertain ? { uncertain: undefined } : {}),
          notice: error.serverCode === "conflict" ? error.message :
          "The request was declined. Check this workspace and the selected accounts." });
        return false;
      }
      this.update({ notice: "Delivery could not be confirmed. Check the saved run before trying again.",
        ...(command.type === "stop" ? {} : { uncertain: command }) });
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
  cancelReview = () => this.update(this.state.resumable
    ? { uncertain: undefined, resumable: false, notice: undefined } : { waiting: undefined });

  async afterChat(request: TeamRequest, submit: () => Promise<boolean | void>) {
    if (this.state.status !== "ready" || !this.state.scope?.environmentId || !this.owner.client.commandHarnessTeam ||
        this.state.runs.some(run => run.id === request.runId)) return;
    if (this.state.waiting || this.state.pending || this.state.uncertain || this.state.runs.some(isWorking)) return;
    const waiting = { request, receipt: captureReviewedSubmission(this.owner.sessionId, request.prompt, submit).catch(() => null) };
    this.update({ waiting, notice: undefined });
    await this.finishReview(waiting, false);
  }

  private async finishReview(waiting: NonNullable<TeamState["waiting"]>, restored: boolean) {
    const generation = this.generation;
    const scope = await waiting.receipt;
    if (generation !== this.generation || this.state.waiting !== waiting) return;
    if (!scope || workspaceIdFromExternalId(scope.workspaceId) !== workspaceIdFromExternalId(this.owner.workspaceId)) {
      this.update({ waiting: undefined, notice: "Could not confirm this chat turn. No review was sent. Check its status before resending." });
      return;
    }
    const command = scheduledReview(waiting.request, scope);
    this.cancelReview();
    if (!command) {
      this.update({ notice: "Could not verify the review request. The chat was sent without reviewers." });
      return;
    }
    if (restored || this.state.status !== "ready" || this.state.runs.some(isWorking)) {
      // A navigation may outlive the builder. Only recover the reviewed
      // command, never submit another builder or silently start a paid call.
      if (!this.state.runs.some(run => matchesTeamReceipt(command, run))) {
        this.update({ uncertain: command, resumable: true });
      }
      return;
    }
    if (!await this.command(command) && generation === this.generation && !this.state.uncertain && !this.state.notice) {
      this.update({ notice: "Reviews could not be scheduled. Check the saved chat before trying again." });
    }
  }
}
