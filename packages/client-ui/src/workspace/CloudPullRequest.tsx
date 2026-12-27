import { useLayoutEffect, useRef, useState } from "react";
import type { AppServerClient } from "@legioncode/sdk";
import { runIdFromTurnId, TurnIdSchema } from "@repo/platform-protocol";
import { PairedDraft, reviewPairedDraft, type DraftReview } from "../conversation/hosted/PairedDraft.js";
import { EnvironmentDialog } from "./EnvironmentDialog.js";

export type CloudDraftTarget = {
  client: AppServerClient;
  workspaceId: string;
  sessionId: string;
  turnId: string;
  runId: string;
  repository: string;
};

export function CloudPullRequest({ target, close }: { target: CloudDraftTarget; close: () => void }) {
  const [title, setTitle] = useState("");
  const [review, present] = useState<DraftReview>();
  const [result, report] = useState("");
  const [loading, setLoading] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => pending.current?.abort(), [target.client]);

  async function prepare() {
    if (pending.current || !title.trim()) return;
    const request = new AbortController();
    pending.current = request;
    const active = () => !request.signal.aborted;
    setLoading(true);
    const { client, workspaceId, sessionId, turnId, repository, runId } = target;
    try {
      if (runIdFromTurnId(TurnIdSchema.parse(turnId)) !== runId) throw new Error("Turn changed");
      const project = await client.readHostedWorkspaceConfiguration({
        workspaceId, includeEnvironments: true, includeDraftSupport: true,
      });
      if (!active()) return;
      if (project.workspaceId !== workspaceId || project.repository.fullName !== repository ||
          !project.workspaceDraftsAvailable || project.checkoutAuthority !== "workspace") {
        report("GitHub draft publication is unavailable for this workspace. Your changes are still saved.");
        return;
      }
      const message = await reviewPairedDraft({ client, workspaceId }, request, sessionId, turnId,
        title.trim(), next => {
          if (!active()) return;
          if (next) setPublishing(false);
          present(next);
        }, active, request.signal, {
          owner: project.repository.owner, repository: project.repository.name, branch: project.selectedBranch,
        });
      if (active()) report(message);
    } catch {
      if (active()) report("Could not confirm the saved turn. Reopen Changes and check the repository.");
    } finally {
      if (active()) {
        pending.current = null;
        setPublishing(false);
        setLoading(false);
      }
    }
  }
  const link = result.match(/^\[(Draft PR #\d+)\]\((https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+)\)(.*)$/);
  return <EnvironmentDialog title="Create GitHub draft PR" width={740}
    close={() => { if (!publishing) close(); }}
    save={loading || result ? undefined : () => void prepare()} action="Review saved changes" disabled={!title.trim()}>
    {result ? <p role="status">{link ? <><a className="underline" target="_blank" rel="noreferrer"
      href={link[2]}>{link[1]}</a>{link[3]}</> : result}</p> :
      review ? <PairedDraft review={review} onConfirm={() => setPublishing(true)} /> :
      loading ? <p role="status">{publishing ? "Publishing the reviewed patch…" : "Checking the saved turn…"}</p> :
      <label className="grid gap-2 text-sm">Commit and draft title
        <input className="rounded-lg border border-white/10 bg-transparent px-3 py-2" value={title}
          onChange={event => setTitle(event.target.value)} maxLength={256} />
        <span className="text-zinc-400">Review the latest saved turn in {target.repository} before confirming publication.</span>
      </label>}
  </EnvironmentDialog>;
}
