import type { AppServerClient } from "@legioncode/sdk";

type ReadRequests = AppServerClient["readLocalSubagentRequests"];
type Params = Parameters<ReadRequests>[0];
type Page = Extract<Awaited<ReturnType<ReadRequests>>, { status: "available" }>;

export function LocalSubagentRequests({ page, suppressed, rootTurnId, loading, buttonClassName, load }: {
  page: Page | null;
  suppressed: boolean;
  rootTurnId: Params["turnId"];
  loading: boolean;
  buttonClassName: string;
  load: (after: Params["after"]) => void;
}) {
  const childRequests = page?.requests.filter((request) => request.turnId !== rootTurnId) ?? [];
  const next = page?.next;
  return (
    <section aria-label="Saved child requests" className="space-y-2">
      <h4 className="text-sm font-medium">Saved child requests</h4>
      {!suppressed ? (
        <div className="flex flex-wrap gap-2">
          <button type="button" className={buttonClassName} aria-disabled={loading}
            onClick={() => { if (!loading) load(null); }}>
            Reload requests
          </button>
          {page ? (
            <button type="button" className={buttonClassName} aria-disabled={loading || !next}
              onClick={() => { if (!loading && next) load(next); }}>
              Next requests
            </button>
          ) : null}
        </div>
      ) : null}
      <p role="status" className="text-sm text-zinc-400">
        {suppressed ? "This parent no longer exposes actionable child requests." :
          loading ? "Loading saved requests…" :
          !page ? "Current child request coverage is unavailable." :
          next ? "More saved requests are available on the next page." :
          childRequests.length === 0 ? "No child requests on this page." : ""}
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
