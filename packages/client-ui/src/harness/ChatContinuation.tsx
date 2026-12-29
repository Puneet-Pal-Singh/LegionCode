import { useContext, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { containsTeamCredential } from "@repo/platform-protocol";
import { PickerModal } from "../workspace/PickerModal.js";
import { WorkspaceDialogFrame } from "../workspace/WorkspaceDialogFrame.js";
import { HandoffHistory } from "./handoffHistory.js";
import { HandoffPreview, useHandoffPreview } from "./HandoffPreview.js";
import type { ChatBuilder, ChatLead } from "./team/TeamPlanner.js";
import type { ReviewSource } from "./team/TeamSession.js";
import { ModelRoute } from "./team/ModelRoute.js";
import { matchesBuilder, requiresFreeReview } from "./team/assignments.js";

export interface ChatContinuationRoute {
  scope: string;
  hostedAgent: boolean;
  confirmed: boolean;
  submit: (text: string, admissionId?: string) => Promise<boolean>;
}

interface Props {
  route: ChatContinuationRoute;
  current?: ChatLead;
  builders?: readonly ChatBuilder[];
  sources?: ReviewSource[];
  expected?: string;
  input: string;
  available: boolean;
  close: () => void;
}

function matches(a: ChatLead, b?: ChatLead) {
  return a.source === b?.source && a.modelId === b.modelId && a.accountId === b.accountId &&
    a.admissionId === b.admissionId && a.hostedAgent === b.hostedAgent;
}

export function ChatContinuation({ route, current, builders, input, available, close, sources, expected }: Props) {
  const title = useId();
  const read = useContext(HandoffHistory);
  const history = read();
  const [snapshot] = useState(() => ({ history, input, scope: route.scope, initial: route.confirmed ? current : undefined }));
  const preview = useHandoffPreview(snapshot.history, snapshot.input.trim(), "cloud", sources ? "none" : undefined);
  const { prepared } = preview;
  const [choice, choose] = useState<ChatLead | undefined>(route.confirmed ? current : undefined);
  const [pending, setPending] = useState<"select" | "send">();
  const [error, report] = useState("");
  const busy = useRef(false);
  const [approval, approve] = useState<string>();

  // Native admission uses the workspace key. A session picker cannot
  // guarantee which of multiple connected keys the server will capture.
  const options = useMemo(() => {
    const accounts = new Map<string, string | null>();
    for (const { source, accountId } of builders ?? []) {
      if (!accounts.has(source)) accounts.set(source, accountId);
      else if (accounts.get(source) !== accountId) accounts.set(source, null);
    }
    return builders?.filter(item => item.admissionId && accounts.get(item.source) === item.accountId) ?? [];
  }, [builders]);
  const target = options.find(item => matches(item, choice));
  const confirmed = route.confirmed && choice && matches(choice, current) && (route.hostedAgent || target);
  const stale = snapshot.scope !== route.scope || snapshot.input !== input || JSON.stringify(snapshot.history) !== JSON.stringify(history);
  const sensitive = containsTeamCredential(prepared.text);
  const freeOnly = requiresFreeReview(snapshot.input);
  const different = expected && current && !matchesBuilder(expected, current);
  const ready = available && confirmed && !pending && !stale && !sensitive && !freeOnly &&
    (!!sources || history.length > 0) && !!snapshot.input.trim() && !prepared.overLimit && (preview.mode === "none" || prepared.included > 0);

  const reviewKey = JSON.stringify([route.scope, route.hostedAgent, current?.source, current?.modelId,
    current?.accountId, current?.admissionId, preview.mode, prepared.text]);
  const consent = ready && approval === reviewKey;
  useLayoutEffect(() => { approve(undefined); }, [ready, reviewKey]);

  async function select(builder: ChatBuilder) {
    if (busy.current) return;
    busy.current = true;
    setPending("select");
    approve(undefined);
    choose(undefined);
    report("");
    try {
      await builder.select();
      choose(builder);
    } catch {
      report("Couldn’t confirm this model and account. Check the picker and select again.");
    } finally {
      busy.current = false;
      setPending(undefined);
    }
  }

  async function send() {
    if (busy.current || !ready || !consent || JSON.stringify(read()) !== JSON.stringify(snapshot.history)) return;
    busy.current = true;
    setPending("send");
    approve(undefined);
    try {
      report("");
      const accepted = route.hostedAgent
        ? await route.submit(prepared.text)
        : target?.admissionId && await route.submit(prepared.text, target.admissionId);
      if (accepted) return close();
    } catch {
      report("Delivery wasn’t confirmed. Check this thread before trying again.");
      return;
    } finally {
      busy.current = false;
      setPending(undefined);
    }
    report("Delivery wasn’t confirmed. Check this thread before trying again.");
  }

  function display(model?: ChatLead) {
    return model ? [{ source: model.source, name: model.modelId, detail: model.source + " · " + model.modelId }] : [];
  }
  return <PickerModal layer="dialog">
    <WorkspaceDialogFrame labelledBy={title} onClose={close} closeDisabled={!!pending}>
      <div className="grid min-h-0 gap-3 overflow-y-auto p-5 text-sm">
        <h2 id={title} className="pr-9 text-lg font-semibold">{sources ? "Build from reviews" : "Continue with another model"}</h2>
        <ModelRoute steps={[
          { role: "Reviewed by", models: sources ?? [] },
          { role: "Previous selection", models: !sources && snapshot.initial && confirmed && !matches(snapshot.initial, current)
            ? display(snapshot.initial) : [] },
          { role: sources ? "Builder" : "Next turn", models: confirmed ? display(current) : [] },
        ]} />
        <p className="text-xs lc-dialog-muted">This conversation stays here. Your model selection takes effect immediately and stays selected if you close this window.</p>
        {sources && <p className="text-xs lc-dialog-muted">This build runs in the current workspace. A device named in the request won’t change where it runs.</p>}
        {different && <p role="status" className="text-xs text-amber-300">
          You requested {expected}. The selected builder is {current?.modelId} on {current?.source}.
        </p>}
        {!route.hostedAgent &&
          <label className="grid min-w-0 gap-1">Model and account
            <select className="lc-dialog-control min-w-0 p-2" value={target?.key ?? ""}
              disabled={!!pending || stale} onChange={event => {
                const builder = options.find(item => item.key === event.target.value);
                if (builder) void select(builder);
              }}>
              <option disabled value="">Choose a connected model</option>
              {options.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
            </select>
          </label>}
        <p className="text-xs lc-dialog-muted">{route.hostedAgent
          ? "To change coding agents, close this window and choose a connection under Next turn."
          : "Only providers with one verified connected account are listed. Choose hosted agents under Next turn."}</p>
        <HandoffPreview dialog {...preview} disabled={!!pending} setMode={mode => { approve(undefined); preview.setMode(mode); }} />
        <p className="text-xs lc-dialog-muted">
          This starts fresh model context in the same chat. Only the conversation text below carries over.
          {!route.hostedAgent && " Later turns start from this handoff."}
        </p>
        <strong>Exact message to send</strong>
        <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words lc-dialog-inset p-3 text-xs">{prepared.text}</pre>
        {stale ? <p role="alert">The draft or conversation changed. Close and reopen to review it.</p>
          : !snapshot.input.trim() ? <p role="status">Write your next request in the chat first.</p>
          : !sources && !history.length ? <p role="status">Wait for the conversation to load.</p>
          : freeOnly ? <p role="alert">This connection can’t verify a zero-cost handoff.</p>
          : sensitive ? <p role="alert">Remove possible credentials or reduce the shared history.</p>
          : prepared.overLimit ? <p role="alert">Shorten your request to 32,000 UTF-8 bytes.</p>
          : pending ? <p role="status">{pending === "select" ? "Checking model…" : "Sending…"}</p>
          : !confirmed || !available ? <p role="status">Confirm an available model and account before sending.</p> : null}
        {error && <p role="alert">{error}</p>}
        <label className="flex items-center gap-2">
          <input type="checkbox" disabled={!ready} checked={!!ready && consent} onChange={event => approve(event.target.checked ? reviewKey : undefined)} />
          {different ? "Use the selected builder instead and share this message with " : "Share this message with "}
          {target?.label ?? current?.modelId ?? "the selected model"}.
        </label>
        <button type="button" className="lc-dialog-primary justify-self-end px-4 py-2"
          disabled={!ready || !consent} onClick={() => void send()}>Send in this thread</button>
      </div>
    </WorkspaceDialogFrame>
  </PickerModal>;
}
