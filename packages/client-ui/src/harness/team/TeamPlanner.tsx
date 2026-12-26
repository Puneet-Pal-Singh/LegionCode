import { useContext, useMemo, useState, useSyncExternalStore } from "react";
import { ArrowRight, Check, ChevronDown, RefreshCw, Users, X } from "lucide-react";
import { HandoffHistory } from "../handoffHistory.js";
import { HandoffPreview, useHandoffPreview } from "../HandoffPreview.js";
import { ProviderIcon } from "../../provider/ProviderIcon.js";
import { captureTarget, routeKey, suggestAssignments, type TeamModel } from "./assignments.js";
import { isWorking, type TeamRequest, type TeamSession } from "./TeamSession.js";
import { containsCredential } from "./reviewSource.js";
import { useTeamCatalog } from "./useTeamCatalog.js";
import type { HarnessStatusRequest } from "@repo/platform-protocol";

export interface ChatLead {
  source: string;
  modelId: string;
  accountId: string;
}

interface Props {
  chatLead?: ChatLead;
  team: TeamSession;
  text: string;
  canSendChat: boolean;
  sendChat: () => Promise<boolean | void>;
  close: () => void;
  accepted: () => void;
}

export function TeamPlanner(props: Props) {
  const { team, close } = props;
  const { scope, status, pending, uncertain, runs, waiting } = useSyncExternalStore(team.subscribe, team.snapshot);
  const blocked = !!(pending || uncertain || waiting || runs.some(isWorking));
  return <section aria-label="Choose agents" className="mb-3 grid min-w-0 gap-3 border-b border-white/10 pb-3 text-xs">
    <div className="flex items-center gap-2">
      <Users size={15} aria-hidden="true" />
      <strong className="flex-1 text-sm font-medium">Work with agents</strong>
      <button type="button" className="rounded-md p-1 hover:bg-white/10" aria-label="Close agent setup" onClick={close}><X size={16} /></button>
    </div>
    {status === "offline" ? <div role="alert">Couldn’t load this conversation’s agents.
      <button type="button" className="ml-2 underline" onClick={team.refresh}>Reconnect</button></div>
      : !scope ? <span role="status">Connecting to this workspace…</span>
      : blocked ? <p role="status">Wait for the current run or check its status above.</p>
      : <AssignmentPanel {...props} scope={scope} />}
  </section>;
}

function AssignmentPanel(props: Props & { scope: HarnessStatusRequest }) {
  const catalog = useTeamCatalog(props.team.owner.client, props.scope);
  if (catalog.loading) return <span role="status">Checking connected models…</span>;
  return <>
    {catalog.failures.length > 0 && <div className="flex items-center gap-2 text-amber-300">
      <span className="min-w-0 flex-1 break-words">Unavailable · {catalog.failures.join(", ")}</span>
      <button type="button" aria-label="Refresh connected models" onClick={catalog.refresh}><RefreshCw size={14} /></button>
    </div>}
    {catalog.options.length === 0
      ? <p>Connect a cloud agent in Settings → Coding agents, then refresh the catalog.
        {!catalog.failures.length && <button type="button" className="ml-2 underline" onClick={catalog.refresh}>Refresh</button>}</p>
      : <Assignments {...props} options={catalog.options} />}
  </>;
}

const button = "inline-flex items-center gap-1 rounded-md border border-white/10 px-2 py-1.5 hover:bg-white/10 disabled:opacity-40";
const icon = (agent: string) => agent === "antigravity" ? "gemini" : agent;
type Lead = "chat" | "review" | TeamModel;

function Assignments({ team, chatLead, text, sendChat, canSendChat, options, close, accepted }: Props & { options: TeamModel[] }) {
  const suggestion = useMemo(() => suggestAssignments(text, options), [text, options]);
  const [lead, setLead] = useState<Lead>(() => suggestion.build ? "chat" : "review");
  const [picked, setPicked] = useState<TeamModel[]>();
  const [permission, setPermission] = useState<string>();
  const [search, setSearch] = useState("");
  const [sending, setSending] = useState(false);
  const reviewers = picked ?? suggestion.reviewers;
  const readHistory = useContext(HandoffHistory);
  // Team replies are included only when the user inserts them into the draft.
  const history = useMemo(() => readHistory(), [readHistory]);
  const preview = useHandoffPreview(history, text, "cloud");
  const proposal = typeof lead !== "string" ? lead : null;
  const budget = proposal && reviewers.length ? 15_000 : 31_000;
  const prompt = text.trim();
  const context = preview.prepared.context.trim();
  const share = JSON.stringify([prompt, context, chatLead, reviewers.map(routeKey)]);
  const expected = suggestion.builder;
  const mismatch = expected && chatLead && ![chatLead.source, chatLead.modelId].some(value =>
    value.toLowerCase() === expected || value.toLowerCase().split(/[^a-z0-9]+/u).includes(expected));
  const approved = permission === share;
  const sensitive = containsCredential(prompt, context);
  const tooLong = prompt.length + context.length > budget || context.length > 24_000;
  const needsChoice = !picked && (suggestion.overflow || suggestion.unresolved.length > 0);
  const valid = !sensitive && !needsChoice && !!prompt && !tooLong && (proposal || reviewers.length > 0) &&
    (lead !== "chat" || (canSendChat && chatLead && approved));
  const filtered = options.filter(option =>
    [option.account, option.label, option.modelId].some(label => label.toLowerCase().includes(search.trim().toLowerCase())));

  function choose(next: Lead) {
    setLead(next);
    setPermission(undefined);
    if (typeof next !== "string") setPicked(reviewers.filter(model => routeKey(model) !== routeKey(next)));
  }

  async function launch() {
    if (!valid || sending) return;
    setSending(true);
    const request: TeamRequest = { type: "start", runId: crypto.randomUUID(), prompt,
      ...(context ? { context } : {}), ...(proposal ? { lead: captureTarget(proposal) } : {}),
      reviewers: reviewers.map(captureTarget) };
    try {
      if (lead === "chat") {
        close();
        await team.afterChat(request, sendChat);
      } else if (await team.command(request)) {
        accepted();
      }
    } finally { setSending(false); }
  }

  return <>
    <label className="flex min-w-0 items-center gap-2">
      <span className="w-14 shrink-0 text-zinc-400">Lead</span>
      {proposal && <ProviderIcon providerId={icon(proposal.harness)} />}
      <select className="min-w-0 flex-1 rounded-lg bg-zinc-800 px-2 py-2 text-zinc-100" value={proposal ? routeKey(proposal) : String(lead)}
        onChange={event => {
          const key = event.target.value;
          const option = options.find(model => routeKey(model) === key);
          if (option) choose(option);
          else if (key === "review" || key === "chat") choose(key);
        }}>
        <option value="chat">{chatLead?.modelId ?? "Current chat model"} → review saved result</option>
        <option value="review">Review this prompt in parallel</option>
        <optgroup label="Cloud proposal · text only">{options.map(model =>
          <option key={routeKey(model)} value={routeKey(model)}>{model.label} · {model.account}</option>)}</optgroup>
      </select>
    </label>
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="mr-1 text-zinc-400">Reviewers</span>
      {reviewers.map(model => <button key={routeKey(model)} type="button" className={button + " bg-white/5"}
        title={model.account} aria-label={"Remove " + model.label + " · " + model.account}
        onClick={() => setPicked(reviewers.filter(item => item !== model))}>
        <ProviderIcon providerId={icon(model.harness)} className="!size-4" />
        <span className="max-w-40 truncate">{model.model}</span><X size={12} /></button>)}
      <span className="ml-auto text-zinc-500">{reviewers.length}/4</span>
    </div>
    {needsChoice && <div className="flex flex-wrap items-center gap-2 text-amber-300">
      {suggestion.overflow && <span>Choose up to four reviewers.</span>}
      {suggestion.unresolved.length > 0 && <span>Choose a model and account for {suggestion.unresolved.join(", ")}.</span>}
      {(reviewers.length > 0 || proposal) &&
        <button type="button" className="underline" onClick={() => setPicked(reviewers)}>Use only selected agents</button>}
    </div>}
    <details open={!reviewers.length} className="group">
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1 text-blue-400">Choose reviewers <ChevronDown size={13} /></summary>
      <input type="search" placeholder="Search connected models and accounts" aria-label="Filter reviewers" value={search}
        className="my-2 w-full rounded-md bg-white/5 px-2 py-1.5" onChange={event => setSearch(event.target.value)} />
      <div className="grid max-h-36 overflow-y-auto">
        {filtered.map(model => {
          const selected = reviewers.includes(model);
          return <button type="button" key={routeKey(model)} aria-pressed={selected}
            disabled={model === proposal || (!selected && reviewers.length >= 4)}
            className="flex min-w-0 items-center gap-2 rounded-md px-1 py-1 hover:bg-white/10 disabled:opacity-40"
            onClick={() => setPicked(selected ? reviewers.filter(item => item !== model) : [...reviewers, model])}>
            <ProviderIcon providerId={icon(model.harness)} />
            <span className="min-w-0 truncate text-left">{model.label}</span>
            <span className="ml-auto max-w-[40%] truncate text-zinc-400">{model.account}</span>
            {selected && <Check className="text-blue-400" size={15} />}
          </button>;
        })}
        {!filtered.length && <p>No matching connected model.</p>}
      </div>
    </details>
    <HandoffPreview {...preview} disabled={sending} />
    {lead === "chat" ? <>
      {chatLead && <div className="flex min-w-0 items-center gap-2">
        <ProviderIcon providerId={icon(chatLead.source)} />
        <strong className="min-w-0 break-all font-medium">{chatLead.source} · {chatLead.modelId}</strong>
      </div>}
      {mismatch && <p role="alert" className="text-amber-300">You mentioned {expected}. Select it in the chat picker or confirm the current model below.</p>}
      {!canSendChat || !chatLead ? <p className="text-amber-300">Choose an available chat model before sending.</p> : <>
        <label className="flex items-start gap-2"><input type="checkbox" checked={approved} onChange={event => setPermission(event.target.checked ? share : undefined)} />
          <span>Run {chatLead.modelId} once and share the completed reply or saved patch and selected history with these cloud reviewers.</span></label>
        <p className="text-zinc-400">Keep this chat open until reviews begin.</p>
      </>}
    </> : <p className="text-zinc-400">{proposal ? "The lead drafts a proposal. Reviewers receive that same proposal." :
      "Each reviewer receives this request and the selected history."} Cloud agents here only return text.</p>}
    {sensitive && <p role="alert">Remove possible credentials from the request or shared history before sending.</p>}
    {tooLong && <p role="alert">Shorten the request or reduce shared history.</p>}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-zinc-400">{lead === "chat" ? "One chat turn + " : ""}{reviewers.length + (proposal ? 1 : 0)} cloud calls · connected accounts may be billed</span>
      <button type="button" className="inline-flex items-center gap-1 rounded-full bg-blue-600 px-3 py-2 font-medium text-white hover:bg-blue-500 disabled:opacity-40"
        disabled={!valid || sending} onClick={() => void launch()}>
        {lead === "chat" ? "Send and review" : proposal ? "Run team" : "Start reviews"}<ArrowRight size={14} />
      </button>
    </div>
  </>;
}
