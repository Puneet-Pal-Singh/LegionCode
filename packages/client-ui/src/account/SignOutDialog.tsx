import { useEffect, useRef, useState } from "react";
import { RunIdSchema, type AppServerClient } from "@legioncode/sdk";
import type { AccountActions } from "./AccountProvider.js";

async function running(client: AppServerClient, owner: string) {
  const groups = await Promise.all([client.listSessions(), client.listArchivedSessions()]);
  return groups.flat().flatMap(session => {
    if (session.userId !== owner) throw new Error("Account changed");
    if (!session.activeRunId) return [];
    return [{ title: session.title, sessionId: session.id, runId: RunIdSchema.parse(session.activeRunId) }];
  });
}

type Jobs = Awaited<ReturnType<typeof running>>;

async function stop(client: AppServerClient, jobs: Jobs, owner: string) {
  for (const { runId, sessionId } of jobs) {
    const scope = await client.getTurnScope({ sessionId, runId });
    if (!scope) throw new Error("Task unavailable");
    const { workspaceId, threadId, turnId, runAttemptId } = scope;
    const result = await client.interruptTurn({
      runId, workspaceId, threadId, sessionId, turnId, runAttemptId, reason: "Stopped before logging out",
    });
    if (result.runId !== runId || (!result.accepted && result.status !== "settled")) throw new Error("Stop unavailable");
  }
  for (let attempt = 0; attempt < 12; attempt++) {
    if (!(await running(client, owner)).length) return;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new Error("Still running");
}

export function SignOutDialog({ actions, close }: { actions: AccountActions; close(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [initial] = useState(actions);
  const [jobs, setJobs] = useState<Jobs>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    let current = true;
    if (initial.user.cloudAccess && !initial.offline) {
      void running(initial.cloudClient(), initial.user.id).then(
        result => { if (current) setJobs(result); },
        () => { if (current) setFailed(true); },
      );
    } else setJobs([]);
    return () => { current = false; element.close(); };
  }, [initial]);

  async function finish(stopFirst: boolean) {
    setBusy(true);
    setError("");
    try {
      if (stopFirst && jobs) {
        await stop(initial.cloudClient(), jobs, initial.user.id);
        setJobs([]);
      }
      await actions.logout();
      close();
    } catch {
      setError("Couldn’t confirm the change. Check your tasks and try again.");
      setBusy(false);
    }
  }

  return <dialog className="lc-dialog-surface lc-signout" ref={dialog} aria-labelledby="signout-title"
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <h2 id="signout-title">Log out on this device?</h2>
    <p>{actions.user.name || actions.user.login} · Local files and history stay on this computer.</p>
    {!jobs && !failed && <p role="status">Checking cloud tasks…</p>}
    {Boolean(jobs?.length) && <ul>{jobs?.map(job => <li key={job.runId}>{job.title || "Cloud task"}</li>)}</ul>}
    {failed || actions.offline ? <p>Cloud status is unavailable. Logging out leaves running tasks active.</p> : null}
    {(failed || actions.offline || Boolean(jobs?.length)) && <p>Running tasks can use machine time. Usage is currently unavailable.</p>}
    {actions.offline && <p>Offline logout removes access on this device. The server session may remain valid until it expires.</p>}
    {error && <p role="alert">{error}</p>}
    <div>
      <button className="lc-dialog-button" disabled={busy} onClick={close}>Cancel</button>
      {Boolean(jobs?.length) && <button className="lc-dialog-button" disabled={busy} onClick={() => void finish(true)}>Stop tasks and log out</button>}
      <button disabled={busy || (!jobs && !failed)} onClick={() => void finish(false)}>
        {busy ? "Confirming…" : jobs?.length ? "Keep running and log out" : "Log out"}
      </button>
    </div>
  </dialog>;
}
