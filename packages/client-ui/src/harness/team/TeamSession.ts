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
export type WriterTask = { key: string; prompt: string };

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
  writerDraft?: { tasks: WriterTask[]; unconfirmed: boolean };
  notice?: string;
  waiting?: { request: TeamRequest };
  uncertain?: Exclude<HarnessTeamCommand, { type: "stop" }>;
}

const initial: TeamState = { runs: [], status: "loading", pending: 0 };
// Opening a child disconnects its parent. Only retain unconfirmed assignments
// in memory for the same authenticated client, workspace and session.
const interrupted = new WeakMap<AppServerClient, Map<string, WriterTask[]>>();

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
  private writerController?: AbortController;
  private readonly sending = new Set<string>();
  private readonly composers = new Set<() => ComposerHandoff | undefined>();
  constructor(readonly owner: TeamOwner) {}

  attachComposer(snapshot: () => ComposerHandoff | undefined) {
    this.composers.add(snapshot);
    return () => { this.composers.delete(snapshot); };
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
    const saved = interrupted.get(client)?.get(key);
    if (saved) {
      interrupted.get(client)?.delete(key);
      this.update({ writerDraft: { tasks: saved, unconfirmed: true } });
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
      const { writerDraft, launching } = this.state;
      if (writerDraft && (launching || writerDraft.unconfirmed)) {
        const drafts = interrupted.get(client) ?? new Map<string, WriterTask[]>();
        drafts.set(key, writerDraft.tasks);
        if (drafts.size > 16) drafts.delete(drafts.keys().next().value!);
        interrupted.set(client, drafts);
      }
      this.writerController?.abort();
      this.failedReads = 0;
      this.state = initial;
    };
  };
  private schedule() {
    clearTimeout(this.timer);
    if (this.state.status === "offline") {
      this.timer = setTimeout(this.refresh, Math.min(60_000, 8000 * 2 ** Math.max(0, this.failedReads - 1)));
    } else if (this.state.pending || this.state.uncertain || this.state.runs.some(isWorking)) {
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
      const uncertain = this.state.uncertain;
      this.failedReads = 0;
      const found = uncertain && runs.some(run => matchesTeamReceipt(uncertain, run));
      this.update({ scope, runs, status: "ready", ...(found ? { uncertain: undefined, notice: undefined } : {}) });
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

  async launch(jobs: WriterJob[], refresh: () => Promise<void>) {
    const { scope, status, launching } = this.state;
    const draft = this.state.writerDraft;
    if (!scope || !draft || draft.unconfirmed || launching || status !== "ready" ||
        !jobs.length || jobs.length > 4 || jobs.length !== draft.tasks.length) return;
    const generation = this.generation;
    const controller = this.writerController = new AbortController();
    this.update({ launching: true, notice: undefined });
    const results = await Promise.allSettled(jobs.map(async job => launchHostedWriter(this.owner.client, {
      ...job, childSessionId: crypto.randomUUID(), parentSessionId: this.owner.sessionId,
      workspaceId: this.owner.workspaceId, environmentId: scope.environmentId,
    }, controller.signal)));
    if (generation !== this.generation) return;
    let stale = false;
    try { await refresh(); } catch { stale = true; }
    if (generation !== this.generation) return;
    const failures = results.flatMap((result, index) => result.status === "rejected"
      ? ["Task " + (index + 1) + " · " + (result.reason instanceof HostedWriterError
        ? result.reason.message : "Check child chats before starting again.")] : []);
    const retained = draft.tasks.filter((_, i) => results[i]?.status === "rejected");
    this.update({ launching: false, writersStale: stale,
      writerDraft: failures.length ? { tasks: retained, unconfirmed: true } : undefined,
      notice: failures.length ? failures.join(" ") : undefined });
    return failures;
  }

  async refreshWriters(reload: () => Promise<void>) {
    const generation = this.generation;
    let stale = false;
    try { await reload(); } catch { stale = true; }
    if (generation === this.generation) this.update({ writersStale: stale });
  }

  command = async (command: HarnessTeamCommand) => {
    const { scope, waiting, pending, uncertain } = this.state;
    const send = this.owner.client.commandHarnessTeam;
    const key = JSON.stringify([command.type, command.runId, "childId" in command ? command.childId : ""]);
    if (!scope || !send || this.sending.has(key)) return false;
    if (command.type !== "stop" && (waiting || pending || (uncertain && command !== uncertain) || this.state.runs.some(isWorking))) return false;
    const generation = this.generation;
    this.sending.add(key);
    this.update({ pending: this.sending.size, notice: undefined });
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
  cancelReview = () => this.update({ waiting: undefined });

  async afterChat(request: TeamRequest, submit: () => Promise<boolean | void>) {
    if (this.state.waiting || this.state.pending || this.state.uncertain || this.state.runs.some(isWorking)) return;
    this.update({ waiting: { request }, notice: undefined });
    const scope = await captureReviewedSubmission(this.owner.sessionId, request.prompt, submit).catch(() => null);
    if (this.snapshot().waiting?.request !== request) return;
    if (!scope || workspaceIdFromExternalId(scope.workspaceId) !== workspaceIdFromExternalId(this.owner.workspaceId)) {
      this.update({ waiting: undefined, notice: "Could not confirm this chat turn. No review was sent. Check its status before resending." });
      return;
    }
    const generation = this.generation;
    const command = scheduledReview(request, scope);
    this.cancelReview();
    if (!command) {
      this.update({ notice: "Could not verify the review request. The chat was sent without reviewers." });
      return;
    }
    if (!await this.command(command) && generation === this.generation && !this.state.uncertain && !this.state.notice) {
      this.update({ notice: "Reviews could not be scheduled. Check the saved chat before trying again." });
    }
  }
}
