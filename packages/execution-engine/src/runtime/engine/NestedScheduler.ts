import { MAX_NESTED_WORKERS } from "@repo/platform-protocol";
import type { WorkerBudget, WorkspaceReservation } from "./WorkerBudget.js";

// Hosted callers wrap leases to release editor claims. The budget identity
// survives that wrapping and can only be dispatched once.
const dispatched = new WeakSet<WorkerBudget>();

/** One owner turn. A normal failed worker returns a report. Rejected jobs
 * carry fatal accounting, cancellation or observation errors to the owner. */
export class NestedScheduler {
  private readonly stop = new AbortController();
  private readonly jobs = new Map<Promise<void>, WorkerBudget>();
  private readonly reports: unknown[] = [];
  private readonly paused = new Set<() => void>();
  private readonly waiting = new Set<() => void>();
  private failure?: { cause: unknown };
  private admitted = 0;
  private collecting = false;
  readonly signal: AbortSignal;

  constructor(parent: AbortSignal) {
    this.signal = AbortSignal.any([parent, this.stop.signal]);
  }

  // Actual dispatches are counted by the provider. Only undispatched
  // child steps are still held against the current turn.
  get heldSteps() {
    let steps = 0;
    for (const budget of this.jobs.values()) steps += budget.heldSteps;
    return steps;
  }

  // An inbox arrival can wake an owner even before the sender has
  // received confirmation and parked at its next model boundary.
  notify() {
    for (const wake of this.waiting) wake();
  }

  get running() { return this.jobs.size > 0; }
  get ready() { return !!(this.failure || this.reports.length || this.paused.size); }
  get hasRoom() {
    return !this.collecting && !this.signal.aborted && this.admitted < MAX_NESTED_WORKERS;
  }

  start(lease: WorkspaceReservation, run: (budget: WorkerBudget, signal: AbortSignal) => Promise<unknown>) {
    if (dispatched.has(lease.budget)) throw new Error("Nested worker already dispatched");
    if (!this.hasRoom || !lease.budget.available) {
      if (this.signal.aborted) lease.budget.stop();
      lease.settle();
      throw new Error("Nested scheduler closed or full");
    }
    const finish = lease.budget.beginJob(this.signal);
    dispatched.add(lease.budget);
    this.admitted++;
    // Publish only after physical release. A failed editor/checkout release
    // must never race a successful report into the owner's next request.
    const job = Promise.resolve().then(() => {
      this.signal.throwIfAborted();
      if (!lease.budget.available) throw new Error("Nested reservation released");
      return run(lease.budget, this.signal);
    }).finally(() => {
      finish();
      lease.settle();
    }).then(report => {
      if (!this.signal.aborted) this.reports.push(report);
    }, cause => {
      this.failure ??= { cause };
      this.stop.abort(cause);
    }).finally(() => {
      this.jobs.delete(job);
      this.notify();
    });
    this.jobs.set(job, lease.budget);
  }

  // Give the immediate owner a model boundary to answer a queued message.
  // Snapshot before generation so a later arrival cannot be released early.
  progress(signal: AbortSignal) {
    if (this.collecting || signal.aborted || this.signal.aborted) return;
    return new Promise<void>(resolve => {
      const resume = () => {
        this.paused.delete(resume);
        signal.removeEventListener("abort", resume);
        this.signal.removeEventListener("abort", resume);
        resolve();
      };
      this.paused.add(resume);
      signal.addEventListener("abort", resume, { once: true });
      this.signal.addEventListener("abort", resume, { once: true });
      this.notify();
    });
  }

  boundary() {
    const paused = [...this.paused];
    return () => paused.forEach(resume => resume());
  }

  async wait() {
    if (!this.running || this.ready || this.signal.aborted) return;
    await new Promise<void>(resolve => {
      const wake = () => {
        this.signal.removeEventListener("abort", wake);
        this.waiting.delete(wake);
        resolve();
      };
      this.waiting.add(wake);
      this.signal.addEventListener("abort", wake, { once: true });
    });
  }

  take() {
    if (this.failure) throw this.failure.cause;
    this.signal.throwIfAborted();
    return this.reports.splice(0);
  }

  // An inspection cannot pause for messaging. Joining its current job
  // must leave admission open for a later grant from the same owner.
  async joinInspection() {
    await Promise.all(this.jobs.keys());
    if (this.failure) throw this.failure.cause;
    this.signal.throwIfAborted();
  }

  async drain(cancel = false) {
    this.collecting = true;
    if (cancel) this.stop.abort();
    this.boundary()();
    await Promise.all(this.jobs.keys());
    if (this.failure) throw this.failure.cause;
  }
}
