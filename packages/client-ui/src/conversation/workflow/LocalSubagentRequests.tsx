import type { AppServerClient } from "@legioncode/sdk";
import type { Member } from "./LocalSubagentInspector.js";

type ReadRequests = AppServerClient["readLocalSubagentRequests"];
type Params = Parameters<ReadRequests>[0];
type Page = Extract<Awaited<ReturnType<ReadRequests>>, { status: "available" }>;

export function LocalSubagentRequests({ page, members, rootTurnId, loading, load, open }: {
  page: Page | null;
  members: readonly Member[];
  rootTurnId: Params["turnId"];
  loading: boolean;
  load: (after: Params["after"]) => void;
  open: (member: Member, row: HTMLButtonElement) => void;
}) {
  const requests = page?.requests.filter(request => request.turnId !== rootTurnId &&
    !members.some(member => member.scope.turnId === request.turnId && member.settledAt)) ?? [];
  if (!page || (!requests.length && !page.next)) return null;
  return (
    <section aria-label="Subagents needing attention" className="mt-2 space-y-1 text-xs text-amber-200">
      {requests.map((request) => {
        const member = members.find((item) => item.scope.turnId === request.turnId);
        return (
          <div key={request.eventId} className="flex items-center justify-between gap-2 rounded-lg bg-amber-300/5 px-3 py-2">
            <span>{member?.name ?? "A subagent"} needs {request.kind === "approval" ? "approval" : "input"}</span>
            {member ? <button type="button" className="font-medium underline underline-offset-4"
              onClick={(event) => open(member, event.currentTarget)}>View request</button> : null}
          </div>
        );
      })}
      {page.next ? <button type="button" disabled={loading} onClick={() => load(page.next)}>More requests</button> : null}
      {page.coverage.rootAfterSequence > 0 ? <button type="button" disabled={loading} onClick={() => load(null)}>First requests</button> : null}
    </section>
  );
}
