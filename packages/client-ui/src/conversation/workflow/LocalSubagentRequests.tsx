import { useLayoutEffect, useRef, useState } from "react";
import type { AppServerClient } from "@legioncode/sdk";

type ReadRequests = AppServerClient["readLocalSubagentRequests"];
type Params = Parameters<ReadRequests>[0];
type Page = Awaited<ReturnType<ReadRequests>>;
type Position = Pick<NonNullable<Params["after"]>, "turnId" | "sequence">;

export function LocalSubagentRequests({ client, scope, buttonClassName }: {
  client: Pick<AppServerClient, "readLocalSubagentRequests">;
  scope: Omit<Params, "after" | "limit">;
  buttonClassName: string;
}) {
  const [page, setPage] = useState<Page | null>(null);
  const [loading, setLoading] = useState(false);
  const active = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => active.current?.abort(), []);

  async function load(after: Params["after"]) {
    active.current?.abort();
    const read = new AbortController();
    active.current = read;
    setLoading(true);
    try {
      const next = await client.readLocalSubagentRequests({ ...scope, after, limit: 32 });
      if (read.signal.aborted) return;
      if (next.status === "available") {
        const tail = next.requests.at(-1);
        const cursor = next.next;
        const ordered = next.requests.every((request, index, requests) => {
          const previous = requests[index - 1] ?? after;
          return previous === null || follows(request, previous);
        });
        const valid = (!after || after.revision === next.revision) && ordered &&
          (!cursor || (cursor.root === scope.turnId && cursor.attemptId === scope.runAttemptId &&
            cursor.revision === next.revision && tail?.turnId === cursor.turnId && tail.sequence === cursor.sequence));
        if (!valid) {
          setPage({ status: "unavailable" });
          return;
        }
      }
      setPage(next);
    } catch {
      if (!read.signal.aborted) setPage({ status: "unavailable" });
    } finally {
      if (!read.signal.aborted) setLoading(false);
    }
  }

  const childRequests = page?.status === "available"
    ? page.requests.filter((request) => request.turnId !== scope.turnId)
    : [];
  const next = page?.status === "available" ? page.next : null;

  return (
    <section aria-label="Saved child requests" className="space-y-2">
      <h4 className="text-sm font-medium">Saved child requests</h4>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={buttonClassName} aria-disabled={loading}
          onClick={() => { if (!loading) void load(null); }}>
          {page ? "Reload requests" : "Load requests"}
        </button>
        {page ? (
          <button type="button" className={buttonClassName} aria-disabled={loading || !next}
            onClick={() => { if (!loading && next) void load(next); }}>
            Next requests
          </button>
        ) : null}
      </div>
      <p role="status" className="text-sm text-zinc-400">
        {loading ? "Loading saved requests…" :
          page?.status === "stale" ? "The request snapshot changed. Reload to continue." :
          page?.status === "unavailable" ? "Saved child requests are unavailable." :
          page?.status === "available" && childRequests.length === 0 ? "No child requests on this page." : ""}
      </p>
      {childRequests.length > 0 ? (
        <ul className="space-y-1">
          {childRequests.map((request) => (
            <li key={request.eventId} className="flex flex-wrap items-center gap-2 text-sm">
              <span className="rounded border border-zinc-700 px-2 py-0.5">
                {request.kind === "approval" ? "Approval requested" : "Input requested"}
              </span>
              <span className="break-all font-mono text-zinc-400">{request.turnId}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function follows(value: Position, previous: Position): boolean {
  return value.turnId > previous.turnId ||
    (value.turnId === previous.turnId && value.sequence > previous.sequence);
}
