import { useContext, useEffect, useState } from "react";
import { HandoffHistory, HandoffPreview, useHandoffPreview } from "@legioncode/client-ui";
import type { HandoffMessage } from "@legioncode/sdk";
import { ThreadInputContentSchema } from "@repo/platform-protocol";
import { useProjectNavigation } from "./DesktopProjectNavigation";
import type { Location } from "./desktop-project-sidebar-model";

export interface ReviewedHandoff {
  owner: string;
  from: string;
  to: string;
  destination: Location;
  text: string;
  prefill?: boolean;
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
    if (!incoming?.prefill || !valid || input) return;
    write(incoming.text);
    setTransfer(null);
  }, [incoming, valid, input, write, setTransfer]);
  const command = active && !welcome && workspace ? {
    name: "handoff", description: "Review this chat and continue on " + label,
    run: () => setReview({ scope, owner, messages: history() }),
    reviewRequest: location === "local" && moveRequest(input)
      ? () => setReview({ scope, owner, messages: history(), directive: input }) : undefined,
  } : undefined;
  if (!active) return { command };
  if (review && review.scope === scope && review.owner === owner && workspace && !welcome &&
      (!review.directive || review.directive === input)) {
    const close = () => setReview(undefined);
    const continueWith = (text: string) => {
      if (!target || !owner) return;
      close();
      if (review.directive) write("");
      setTransfer(text ? { owner, from: workspace, to: target, destination, text, prefill: Boolean(review.directive) } : null);
      open(destination, { kind: "project", id: target });
    };
    return { command, panel: <Review key={scope} messages={review.messages} destination={destination} moving={Boolean(review.directive)}
      label={label} close={close} onContinue={target && owner ? continueWith : undefined}
      onChoose={!target && owner ? () => { close(); open(destination, { kind: "picker" }); } : undefined} /> };
  }
  // Only an empty new chat in the verified counterpart may receive text.
  // Recheck the reverse mapping after navigation and before touching a draft.
  if (!incoming || !transfer) return { command };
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

function Review({ messages, destination, label, moving, close, onContinue, onChoose }: {
  messages: readonly HandoffMessage[]; destination: Location; label: string;
  moving: boolean;
  close: () => void; onContinue?: (text: string) => void; onChoose?: () => void;
}) {
  const [request, setRequest] = useState(messages.length ? "Continue the task from the reviewed conversation. Check the current repository state before making changes." : "");
  const preview = useHandoffPreview(messages, moving ? request : "", destination);
  const ready = (!moving || Boolean(request.trim())) && !preview.prepared.overLimit &&
    (preview.mode === "none" || preview.prepared.included > 0 || (moving && !messages.length));
  return <section aria-label="Review handoff" className={panel}>
    <p>Continue on {label}</p>
    <HandoffPreview {...preview} />
    {moving && <label className="grid gap-1">Next request
      <textarea className="rounded-lg border border-white/10 bg-transparent p-2" rows={3}
        value={request} onChange={event => setRequest(event.target.value)} />
    </label>}
    <p className="text-xs text-zinc-400">Review the text for secrets. Files and uncommitted changes stay here. Nothing is sent until you submit the new draft.</p>
    {!messages.length ? <p role="status">No saved conversation is available yet.</p> :
      !onContinue && <p role="status">{onChoose ? "Link the same GitHub repository in both locations, then retry /handoff." : "Connect your Cloud account to continue."}</p>}
    <div className="flex items-center justify-end gap-4">
      <button type="button" onClick={close}>Cancel</button>
      {onChoose ? <button type="button" className={action} onClick={onChoose}>Choose project</button> :
        <button type="button" className={action} disabled={!onContinue || !ready}
          onClick={() => onContinue?.(preview.prepared.text)}>{moving ? "Open Cloud draft" : "Open new draft"}</button>}
    </div>
  </section>;
}
