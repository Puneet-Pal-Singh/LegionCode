import { useEffect, useState } from "react";
import type { HostedSession, HostedSessionPullRequest, TurnDiffPayload } from "@repo/platform-protocol";
import type { CloudHost } from "./cloudDispatch.js";
import { readWorkerScope, type WorkerBinding } from "./cloudWorkerScope.js";

type Terminal = NonNullable<HostedSession["lastTerminalTurnId"]>;
type Review = {
  diff: TurnDiffPayload | null | undefined;
  links: HostedSessionPullRequest[] | undefined;
};

async function readReview(client: CloudHost["client"], worker: WorkerBinding, terminal: Terminal,
  signal: AbortSignal): Promise<Review> {
  const scope = await readWorkerScope(client, worker, signal);
  if (!scope || scope.turnId !== terminal) throw new Error("Worker turn changed");
  const [changes, pulls] = await Promise.allSettled([
    client.getTurnDiff({ turnId: scope.turnId }),
    client.getSessionPullRequests(scope.sessionId, signal),
  ]);
  signal.throwIfAborted();
  const diff = changes.status === "fulfilled" ? changes.value.diff : undefined;
  if (diff && (diff.turnId !== terminal || diff.startSnapshot.turnId !== terminal ||
    diff.terminalSnapshot.turnId !== terminal || diff.startSnapshot.phase !== "start" ||
    diff.terminalSnapshot.phase !== "terminal")) throw new Error("Unexpected workspace snapshots");
  const summary = pulls.status === "fulfilled" ? pulls.value : null;
  const links = summary?.sessionId === scope.sessionId && summary.status === "available"
    ? summary.pullRequests : undefined;
  return { diff, links };
}

// The terminal diff belongs to the latest worker turn. PR links can originate
// anywhere in its conversation and are never evidence of an individual push.
export function CloudWorkerDelivery({ host, session }: { host: CloudHost; session: HostedSession }) {
  const { id, userId, threadId, workspaceId, activeRunId, latestRunId, dispatch } = session;
  const terminal = session.lastTerminalTurn?.turnId ?? session.lastTerminalTurnId;
  if (!terminal || !latestRunId || !threadId || !workspaceId || session.archivedAt ||
    (activeRunId && activeRunId !== latestRunId) || (session.status !== "completed" && session.status !== "failed" && activeRunId) ||
    !dispatch || userId !== host.owner || dispatch.owner !== userId ||
    dispatch.source.kind !== host.source.kind || dispatch.source.id !== host.source.id) return null;
  const key = JSON.stringify([id, userId, threadId, workspaceId, activeRunId, latestRunId, terminal, dispatch.requestId]);
  return <DeliveryDetails key={key} client={host.client} terminal={terminal}
    worker={{ id, userId, threadId, workspaceId, activeRunId, latestRunId }} />;
}

function DeliveryDetails({ client, worker, terminal }: {
  client: CloudHost["client"]; worker: WorkerBinding; terminal: Terminal;
}) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ client: CloudHost["client"]; attempt: number; data: Review | null }>();
  const { id, userId, threadId, workspaceId, activeRunId, latestRunId } = worker;
  useEffect(() => {
    if (!attempt) return;
    const controller = new AbortController();
    const binding = { id, userId, threadId, workspaceId, activeRunId, latestRunId };
    void readReview(client, binding, terminal, controller.signal).then(
      data => { if (!controller.signal.aborted) setResult({ client, attempt, data }); },
      () => { if (!controller.signal.aborted) setResult({ client, attempt, data: null }); },
    );
    return () => controller.abort();
  }, [client, id, userId, threadId, workspaceId, activeRunId, latestRunId, terminal, attempt]);
  const data = result?.client === client && result.attempt === attempt ? result.data : undefined;
  return <details onToggle={event => {
    setResult(undefined);
    setAttempt(event.currentTarget.open ? 1 : 0);
  }}>
    <summary className="cursor-pointer">Review saved changes and pull requests</summary>
    {attempt > 0 && <div className="mt-2 space-y-2">
      {data === undefined ? <p role="status">Loading saved changes…</p>
        : data === null ? <p role="alert">Couldn’t confirm this worker’s latest turn. Refresh worker activity.</p>
        : <>
          <SavedChanges diff={data.diff} />
          <PullRequests links={data.links} />
          <p>CI status is unverified. Check the pull request for build results.</p>
        </>}
      {data !== undefined && <button type="button" className="underline" onClick={() => setAttempt(n => n + 1)}>
        Refresh review
      </button>}
    </div>}
  </details>;
}

function SavedChanges({ diff }: Pick<Review, "diff">) {
  if (diff === undefined) return <p>Couldn’t retrieve the saved diff.</p>;
  if (!diff) return <p>No saved diff is available for this turn.</p>;
  return <>
    <p>Start <code title={diff.startSnapshot.headSha}>{diff.startSnapshot.headSha.slice(0, 12)}</code>
      {" · "}End <code title={diff.terminalSnapshot.headSha}>{diff.terminalSnapshot.headSha.slice(0, 12)}</code></p>
    <p>{diff.files.length} changed {diff.files.length === 1 ? "file" : "files"} in the latest turn</p>
    <ul className="max-h-40 overflow-auto">
      {diff.files.map((file, index) => <li key={index} className="break-all">
        <bdi>{file.path}</bdi> · {file.status}
        {file.additions !== null && <span className="text-emerald-300"> +{file.additions}</span>}
        {file.deletions !== null && <span className="text-red-300"> −{file.deletions}</span>}
      </li>)}
    </ul>
    {diff.patch && <details>
      <summary className="cursor-pointer">View patch</summary>
      <pre className="mt-1 max-h-64 overflow-auto whitespace-pre rounded-md bg-black/30 p-2" dir="ltr">{diff.patch}</pre>
    </details>}
  </>;
}

function PullRequests({ links }: Pick<Review, "links">) {
  if (!links) return <p>Pull request details are unavailable. Check GitHub access.</p>;
  if (!links.length) return <p>No verified pull requests linked to this chat.</p>;
  return <ul aria-label="Pull requests linked to the worker chat">
    {links.map(link => {
      const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d*)\/?$/u.exec(link.url);
      if (!match || Number(match[2]) !== link.number) return <li key={link.number}>Unverified pull request link</li>;
      return <li key={link.url}>
        <a href={link.url} target="_blank" rel="noopener noreferrer" className="text-sky-300 hover:underline">
          {match[1]}#{link.number} · <bdi>{link.title}</bdi>
        </a> · {link.draft && link.state === "open" ? "draft" : link.state}
      </li>;
    })}
  </ul>;
}
