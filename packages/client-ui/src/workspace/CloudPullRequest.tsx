import { useLayoutEffect, useState } from "react";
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
  const [review, present] = useState<DraftReview>();
  const [result, report] = useState("");
  const [publishing, setPublishing] = useState(false);

  useLayoutEffect(() => {
    const request = new AbortController();
    const active = () => !request.signal.aborted;
    const { client, workspaceId, sessionId, turnId, repository, runId } = target;
    async function prepare() {
      if (runIdFromTurnId(TurnIdSchema.parse(turnId)) !== runId) throw new Error("Turn changed");
      return reviewPairedDraft({ client, workspaceId }, request, sessionId, turnId,
        "", next => {
          if (!active()) return;
          if (next) setPublishing(false);
          present(next);
        }, active, request.signal, { fullName: repository });
    }
    void prepare().catch(() => "Could not confirm the saved turn. Reopen Changes and check the repository.")
      .then(message => {
        if (active()) {
          setPublishing(false);
          report(message);
        }
      });
    return () => request.abort();
  }, [target]);

  const link = result.match(/^\[((?:Draft )?PR #\d+)\]\((https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+)\)(.*)$/);
  return <EnvironmentDialog title={link ? "GitHub pull request" : "Create GitHub draft PR"} width={740}
    close={close} closeDisabled={publishing} hideFooter={!result}>
    {result ? <p role="status">{link ? <><a className="underline" target="_blank" rel="noreferrer"
      href={link[2]}>{link[1]}</a>{link[3]}</> : result}</p> :
      review ? <PairedDraft review={review} onConfirm={() => setPublishing(true)} onCancel={close} /> :
      <p role="status">{publishing ? "Publishing the reviewed patch…" : "Checking the saved turn…"}</p>}
  </EnvironmentDialog>;
}
