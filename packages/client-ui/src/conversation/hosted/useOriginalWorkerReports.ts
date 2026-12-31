import { useLayoutEffect, useRef, useState } from "react";
import type { AppServerClient } from "@legioncode/sdk";
import type { HostedSession } from "@repo/platform-protocol";
import { OriginalWorkerReport } from "./originalWorkerReport.js";
import type { WorkerResult } from "./useCloudWorkerEvidence.js";

export function reportBinding(worker: HostedSession) {
  return JSON.stringify([worker.userId, worker.workspaceId, worker.id, worker.threadId, worker.dispatch,
    worker.activeRunId, worker.latestRunId, worker.lastTerminalTurnId, worker.archivedAt]);
}

type Proof = WorkerResult | null | "paused";
type Snapshot = { client: AppServerClient; proofs: Map<string, Proof> };

// Only ticketed, settled workers with a later terminal need a historical read.
// Serialize them independently of the tray and discard retired ticket data.
export function useOriginalWorkerReports(client: AppServerClient, jobs: Map<string, HostedSession>, enabled: boolean) {
  const [snapshot, setSnapshot] = useState<Snapshot>(() => ({ client, proofs: new Map() }));
  const proofs = snapshot.client === client ? snapshot.proofs : new Map<string, Proof>();
  const next = enabled ? [...jobs.keys()].find(key => !proofs.has(key)) : undefined;
  const current = useRef(jobs);
  const readers = useRef(new Map<string, OriginalWorkerReport>());
  useLayoutEffect(() => {
    current.current = jobs;
    if (snapshot.client !== client) readers.current.clear();
    for (const key of readers.current.keys()) if (!jobs.has(key)) readers.current.delete(key);
    if (snapshot.client !== client || [...proofs.keys()].some(key => !jobs.has(key))) {
      setSnapshot({ client, proofs: new Map([...proofs].filter(([key]) => jobs.has(key))) });
    }
  });
  useLayoutEffect(() => {
    if (!next) return;
    const worker = current.current.get(next);
    if (!worker) return;
    const controller = new AbortController();
    const reader = readers.current.get(next) ?? new OriginalWorkerReport();
    readers.current.set(next, reader);
    const finish = (proof: Proof) => {
      if (controller.signal.aborted) return;
      controller.abort();
      if (proof !== "paused") readers.current.delete(next);
      setSnapshot(previous => previous.client === client
        ? { client, proofs: new Map(previous.proofs).set(next, proof) } : previous);
    };
    // Desktop IPC may still be awaiting the admission after signal abort.
    const timer = setTimeout(() => finish("paused"), 20_000);
    void reader.read(client, worker, controller.signal).then(finish, () => finish("paused"));
    return () => { clearTimeout(timer); controller.abort(); };
  }, [client, next]);

  const retry = enabled && !next && [...proofs.values()].includes("paused") ? () => {
    setSnapshot({ client, proofs: new Map([...proofs].filter(([, value]) => value !== "paused")) });
  } : undefined;
  return { proofs, retry };
}
