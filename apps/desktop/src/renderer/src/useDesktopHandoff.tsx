import { useContext, useEffect, useState } from "react";
import { HandoffHistory, HandoffPreview, useHandoffPreview } from "@legioncode/client-ui";
import type { HandoffMessage } from "@legioncode/sdk";
import { ThreadInputContentSchema } from "@repo/platform-protocol";
import { WebHandoffReview } from "./WebHandoffReview";
import { useProjectNavigation } from "./DesktopProjectNavigation";
import type { Location } from "./desktop-project-sidebar-model";

export interface ReviewedHandoff {
  owner: string;
  from: string;
  to: string;
  destination: Location;
  text: string;
  prefill?: boolean;
  companion?: string;
}

// Match a standalone request, never an example, quotation or question about Cloud.
function moveRequest(input: string) {
  return /^(?:please\s+)?(?:move|send|take)\s+(?:this(?:\s+(?:task|chat|conversation))?|it)\s+to\s+(?:the\s+)?cloud[.!]?$/iu.test(input.trim());
}

const action = "rounded-full bg-zinc-100 px-3 py-1.5 text-xs font-medium text-zinc-950 disabled:opacity-50";
const panel = "composer-surface mb-2 max-h-[45dvh] overflow-y-auto text-sm text-zinc-200 space-y-2";

export function useDesktopHandoff(location: Location, workspace: string | null, scope: string,
  enabled: boolean, welcome: boolean, input: string, write: (value: string) => void) {
  const { cloud, lists, transfer, setTransfer, open, location: current } = useProjectNavigation();
  const history = useContext(HandoffHistory);
  const [review, setReview] = useState<{ scope: string; owner: string | null; messages: readonly HandoffMessage[]; directive?: string }>();
  const owner = cloud.accountKey;
  const destination = location === "local" ? "cloud" : "local";
  const label = destination === "cloud" ? "Cloud" : "this computer";
  const target = workspace && (location === "local" ? lists.localToCloud : lists.cloudToLocal).get(workspace);
  const active = enabled && current === location;
  const incoming = active && welcome && owner && transfer?.owner === owner && transfer.destination === location &&
    transfer.to === workspace && transfer.from === target ? transfer : null;
  const valid = Boolean(incoming && ThreadInputContentSchema.safeParse({ text: incoming.text, images: [] }).success);
  useEffect(() => {
    if (!incoming?.prefill || !valid) return;
    if (input) {
      setTransfer(current => current === incoming ? { ...incoming, prefill: false } : current);
      return;
    }
    write(incoming.text);
    setTransfer(null);
  }, [incoming, valid, input, write, setTransfer]);
  const parallel = /^(?:please\s+)?(?:use|start|run|spin up)\s+(?:more|two|2)\s+cloud\s+agents[.!]?$/iu.test(input.trim());
  const command = active && !welcome && workspace ? {
    name: "handoff", description: "Review this chat and continue on " + label,
    run: () => setReview({ scope, owner, messages: history() }),
    reviewRequest: location === "local" && (moveRequest(input) || parallel)
      ? () => setReview({ scope, owner, messages: history(), directive: input }) : undefined,
  } : undefined;
  if (!active) return { command };
  if (review && review.scope === scope && review.owner === owner && workspace && !welcome &&
      (!review.directive || review.directive === input)) {
    const close = () => setReview(undefined);
    const continueWith = (text: string, companion?: string) => {
      if (!target || !owner) return;
      close();
      if (review.directive) write("");
      setTransfer(text ? { owner, from: workspace, to: target, destination, text, companion, prefill: !companion && Boolean(review.directive) } : null);
      open(destination, { kind: "project", id: target });
    };
    return { command, panel: <Review key={scope} webWorkspace={destination === "cloud" && target && owner && !review.directive ? target : undefined} messages={review.messages} destination={destination} moving={Boolean(review.directive)} parallel={Boolean(review.directive && parallel)}
      label={label} close={close} onContinue={target && owner ? continueWith : undefined}
      onChoose={!target && owner ? () => { close(); open(destination, { kind: "picker" }); } : undefined} /> };
  }
  // Only an empty new chat in the verified counterpart may receive text.
  // Recheck the reverse mapping after navigation and before touching a draft.
  if (!incoming || !transfer) return { command };
  if (incoming.companion) return { command, pair: {
    first: incoming.text, second: incoming.companion,
    dismiss: () => setTransfer(current => current === incoming ? null : current),
  } };
  return { command, panel: <section aria-label="Continue conversation" className={panel}>
    <details><summary className="cursor-pointer">Reviewed handoff from {location === "cloud" ? "this computer" : "Cloud"}</summary>
      <pre className="mt-2 whitespace-pre-wrap break-words text-xs">{transfer.text}</pre></details>
    <p className="text-xs text-zinc-400">{!valid ? "Choose less history in the original chat." : input ?
      "Clear the draft before inserting the handoff." : "Insert the text, add your next request, then send."}</p>
    <div className="flex items-center justify-end gap-4">
      <button type="button" onClick={() => setTransfer(null)}>Discard</button>
      <button type="button" className={action} disabled={!valid || Boolean(input)}
        onClick={() => { write(transfer.text); setTransfer(null); }}>Insert into draft</button>
    </div>
  </section> };
}

function Review({ messages, webWorkspace, destination, label, moving, parallel, close, onContinue, onChoose }: {
  webWorkspace?: string; messages: readonly HandoffMessage[]; destination: Location; label: string;
  moving: boolean; parallel: boolean;
  close: () => void; onContinue?: (text: string, companion?: string) => void; onChoose?: () => void;
}) {
  const [second, setSecond] = useState("Review the task independently for regressions and missing verification. Report findings only. Do not change files.");
  const [request, setRequest] = useState(messages.length ? "Continue the task from the reviewed conversation. Check the current repository state before making changes." : "");
  const longest = parallel && second.length > request.length ? second : request;
  const preview = useHandoffPreview(messages, moving ? longest : "", destination);
  const first = preview.prepared.context + (moving ? request : "");
  const companion = parallel ? preview.prepared.context + second : undefined;
  const ready = (!parallel || (Boolean(second.trim()) && second.trim() !== request.trim())) && (!moving || Boolean(request.trim())) && !preview.prepared.overLimit &&
    (preview.mode === "none" || preview.prepared.included > 0 || (moving && !messages.length));
  return <section aria-label="Review handoff" className={panel}>
    <p>Handoff to {label}</p>
    <HandoffPreview {...preview} />
    {webWorkspace && <WebHandoffReview key={webWorkspace + preview.mode} workspaceId={webWorkspace} carried={preview.prepared.carried} />}
    {moving && <label className="grid gap-1">{parallel ? "First agent" : "Next request"}
      <textarea className="rounded-lg border border-white/10 bg-transparent p-2" rows={3}
        value={request} onChange={event => setRequest(event.target.value)} />
    </label>}
    {parallel && <label className="grid gap-1">Second agent
      <textarea className="rounded-lg border border-white/10 bg-transparent p-2" rows={3}
        value={second} onChange={event => setSecond(event.target.value)} />
    </label>}
    <p className="text-xs text-zinc-400">Review the text for secrets. Files and uncommitted changes stay here. Continuing opens a draft without running an agent.</p>
    {!messages.length ? <p role="status">No saved conversation is available yet.</p> :
      !onContinue && <p role="status">{onChoose ? "Link the same GitHub repository in both locations, then retry /handoff." : "Connect your Cloud account to continue."}</p>}
    <div className="flex items-center justify-end gap-4">
      <button type="button" onClick={close}>Cancel</button>
      {onChoose ? <button type="button" className={action} onClick={onChoose}>Choose project</button> :
        <button type="button" className={action} disabled={!onContinue || !ready}
          onClick={() => onContinue?.(first, companion)}>{parallel ? "Review two Cloud chats" : destination === "cloud" ? "Continue in Cloud" : "Continue on this computer"}</button>}
    </div>
  </section>;
}
