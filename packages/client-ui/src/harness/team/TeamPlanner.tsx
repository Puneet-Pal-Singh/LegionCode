import { useContext, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ArrowRight, Check, ChevronDown, RefreshCw, Users, X } from "lucide-react";
import { HandoffHistory } from "../handoffHistory.js";
import { HandoffPreview, useHandoffPreview } from "../HandoffPreview.js";
import { ProviderIcon } from "../../provider/ProviderIcon.js";
import { captureTarget, isPublicFree, matchesBuilder, resolveMention, routeKey, suggestAssignments, type TeamModel } from "./assignments.js";
import { isWorking, type TeamRequest, type TeamSession } from "./TeamSession.js";
import { ChatBuilderPicker } from "./ChatBuilderPicker.js";
import { TeamProfiles, useTeamProfiles } from "./TeamProfiles.js";
import { containsCredential } from "./reviewSource.js";
import { useTeamCatalog } from "./useTeamCatalog.js";
import { WriterPlanner } from "./WriterPlanner.js";
import { ModelRoute } from "./ModelRoute.js";
import { focusLabel, reviewAssignments } from "./reviewAssignments.js";
import { useWriterNavigation } from "./WriterNavigation.js";
import { HarnessReviewFocusSchema, hasDuplicateReviewers, MAX_HARNESS_TEAM_RUNS, type HarnessStatusRequest } from "@repo/platform-protocol";

export interface ChatLead {
  source: string;
  modelId: string;
  accountId: string;
  admissionId?: string;
  hostedAgent?: true;
}

export interface ChatBuilder extends ChatLead {
  account?: string;
  key: string;
  label: string;
  select: () => Promise<void>;
}

export type ReviewedBuilder = { providerId: string; modelId: string; credentialId: string; admissionId: string };

interface Props {
  builders?: readonly ChatBuilder[];
  chatLead?: ChatLead;
  team: TeamSession;
  text: string;
  canSendChat: boolean;
  planMode?: boolean;
  sendChat: (builder?: ReviewedBuilder) => Promise<boolean | void>;
  close: () => void;
  accepted: () => void;
}

export function TeamPlanner(props: Props) {
  const { team, close } = props;
  const closeButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => { closeButton.current?.focus(); }, [team]);
  const { scope, status, pending, uncertain, runs, waiting } = useSyncExternalStore(team.subscribe, team.snapshot);
  const blocked = !!(pending || uncertain || waiting || runs.some(isWorking));
  return <section aria-label="Choose agents" onKeyDown={event => {
    if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return;
    event.stopPropagation();
    event.preventDefault();
    close();
  }} className="mb-3 grid min-w-0 grid-cols-1 gap-3 border-b border-white/10 pb-3 text-xs [overflow-wrap:anywhere]">
    <div className="flex items-center gap-2">
      <Users size={15} aria-hidden="true" />
      <strong className="flex-1 text-sm font-medium">Work with agents</strong>
      <button ref={closeButton} type="button" className="rounded-md p-1 hover:bg-white/10" aria-label="Close agent setup" onClick={close}><X size={16} /></button>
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
  const links = useWriterNavigation(props.team);
  const [delegate, setDelegate] = useState(false);
  const { launching, runs } = useSyncExternalStore(props.team.subscribe, props.team.snapshot);
  const parent = links && !links.current.writer ? links : null;
  return <>
    {parent && <div className="flex gap-1 rounded-lg bg-black/15 p-1">
      {["Review", "Delegate builds"].map((name, index) =>
        <button key={name} type="button" disabled={launching} aria-pressed={delegate === !!index}
          className="flex-1 rounded-md py-1.5 text-zinc-400 hover:text-inherit aria-pressed:bg-white/10 aria-pressed:text-inherit"
          onClick={() => setDelegate(!!index)}>{name}</button>)}
    </div>}
    {catalog.failures.length > 0 && <div className="flex items-center gap-2 text-amber-300">
      <span className="min-w-0 flex-1 break-words">Unavailable · {catalog.failures.join(", ")}</span>
      <button type="button" aria-label="Refresh connected models" onClick={catalog.refresh}><RefreshCw size={14} /></button>
    </div>}
    {delegate && parent ? <WriterPlanner {...props} key={parent.current.id} options={catalog.options}
      refresh={parent.refresh} branch={parent.branch} pending={!!launching} />
      : runs.length >= MAX_HARNESS_TEAM_RUNS ? <p role="status">Review history is full. Start a new conversation for more reviews.</p>
      : catalog.loading ? <span role="status">Checking connected models…</span>
      : catalog.options.length === 0
      ? <p>Connect a cloud agent in Settings → Coding agents, then refresh the catalog.
        {!catalog.failures.length && <button type="button" className="ml-2 underline" onClick={catalog.refresh}>Refresh</button>}</p>
      : <Assignments {...props} options={catalog.options} />}
  </>;
}

const button = "inline-flex items-center gap-1 rounded-md border border-white/10 px-2 py-1.5 hover:bg-white/10 disabled:opacity-40";
const icon = (agent: string) => agent === "antigravity" ? "gemini" : agent;
type Lead = "chat" | "review" | TeamModel;

function Assignments({ team, chatLead, builders = [], text, sendChat, canSendChat, planMode, options, close, accepted }: Props & { options: TeamModel[] }) {
  const profiles = useTeamProfiles();
  const suggestion = useMemo(() => suggestAssignments(text, options, profiles), [text, options, profiles]);
  const [leadChoice, setLead] = useState<Lead>();
  const lead = leadChoice ?? (suggestion.build && !suggestion.reviewFirst ? "chat" : "review");
  const [changing, setChanging] = useState(false);
  const [changeFailed, setChangeFailed] = useState(false);
  const [picked, setPicked] = useState<TeamModel[]>();
  const [confirmedSelection, confirmSelection] = useState<string>();
  const [permission, setPermission] = useState<string>();
  const [search, setSearch] = useState("");
  const [sending, setSending] = useState(false);
  const { assigned, missing, reviewersInOrder: reviewers } = useMemo(() => reviewAssignments(
    suggestion.reviewIntents, options, profiles, picked ?? suggestion.reviewers, suggestion.freeReview,
  ), [suggestion, options, profiles, picked]);
  const [focus, setFocus] = useState<Record<string, TeamRequest["reviewers"][number]["focus"]>>({});
  const targets = reviewers.map(model => {
    const profile = suggestion.mentioned.find(item => item.modelId === model.modelId && item.harness === model.harness);
    const label = profile ? "@" + profile.name + " · " + model.label : model.label;
    const key = routeKey(model);
    return { ...captureTarget(model), label, focus: Object.hasOwn(focus, key) ? focus[key] : assigned.get(key) };
  });
  const [summaryKey, setSummaryKey] = useState("");
  const synthesis = reviewers.length ? options.find(option => routeKey(option) === summaryKey) : undefined;
  const readHistory = useContext(HandoffHistory);
  // Team replies are included only when the user inserts them into the draft.
  const history = useMemo(() => readHistory(), [readHistory]);
  const preview = useHandoffPreview(history, text, "cloud");
  const proposal = typeof lead !== "string" ? lead : null;
  const budget = proposal && reviewers.length ? 15_000 : 31_000;
  const prompt = text.trim();
  const context = preview.prepared.context.trim();
  const share = JSON.stringify([prompt, context, planMode, chatLead, targets, proposal && routeKey(proposal), synthesis && routeKey(synthesis)]);
  const approved = permission === share;
  const builder = chatLead?.admissionId && !chatLead.hostedAgent ? {
    providerId: chatLead.source, modelId: chatLead.modelId, credentialId: chatLead.accountId, admissionId: chatLead.admissionId,
  } : undefined;
  const builderReady = chatLead?.hostedAgent || !!builder;
  const sensitive = containsCredential(prompt, context);
  const tooLong = prompt.length + context.length > budget || context.length > 24_000;
  const unresolved = suggestion.unresolved.filter(token =>
    !suggestion.reviewIntents.some(intent => intent.token === token) &&
    !resolveMention(token, options, profiles).some(model => reviewers.includes(model)));
  const differentBuilder = lead === "chat" && suggestion.builder && chatLead && !matchesBuilder(suggestion.builder, chatLead);
  const selection = JSON.stringify([text, chatLead, targets, proposal ? routeKey(proposal) : lead, missing.map(item => item.token)]);
  const needsChoice = confirmedSelection !== selection && (suggestion.overflow || missing.length > 0 || unresolved.length > 0 || !!differentBuilder);
  const freeRoutes = reviewers.length > 0 && reviewers.every(isPublicFree) &&
    (!proposal || isPublicFree(proposal)) && (!synthesis || isPublicFree(synthesis));
  const blockedBuilder = lead === "chat" && suggestion.freeBuilder;
  const priceBlocked = blockedBuilder || (suggestion.freeReview && !freeRoutes);
  const duplicate = hasDuplicateReviewers(reviewers);
  const planBlocked = lead === "chat" && planMode && suggestion.build;
  const valid = !planBlocked && !duplicate && !changing && !sensitive && !priceBlocked && !needsChoice && !!prompt && !tooLong && (proposal || reviewers.length > 0) &&
    (lead !== "chat" || (canSendChat && builderReady && approved));
  const filtered = options.filter(option => (reviewers.includes(option) || !suggestion.freeReview || isPublicFree(option)) &&
    [option.account, option.label, option.modelId].some(label => label.toLowerCase().includes(search.trim().toLowerCase())));

  function choose(next: Lead) {
    setLead(next);
    setPermission(undefined);
    if (typeof next !== "string") setPicked(reviewers.filter(model => routeKey(model) !== routeKey(next)));
  }

  async function switchBuilder(builder: ChatBuilder) {
    if (changing || sending) return;
    setPermission(undefined);
    setChangeFailed(false);
    setChanging(true);
    try {
      await builder.select();
    } catch {
      setChangeFailed(true);
    } finally {
      setChanging(false);
    }
  }

  async function launch() {
    if (!valid || sending) return;
    setSending(true);
    const request: TeamRequest = { type: "start", runId: crypto.randomUUID(), prompt,
      ...(context ? { context } : {}), ...(proposal ? { lead: captureTarget(proposal) } : {}),
      ...(synthesis ? { synthesis: captureTarget(synthesis) } : {}),
      reviewers: targets };
    try {
      if (lead === "chat") {
        close();
        await team.afterChat(request, () => sendChat(builder));
      } else if (await team.command(request)) {
        accepted();
      }
    } finally { setSending(false); }
  }

  const activeBuilder = chatLead && builders.find(builder => builder.source === chatLead.source &&
    builder.modelId === chatLead.modelId && builder.accountId === chatLead.accountId);
  function display(model: TeamModel) {
    const nickname = profiles.find(item => item.harness === model.harness && item.modelId === model.modelId);
    return { source: model.harness, name: nickname?.name ?? model.model, account: model.account,
      detail: [model.label, model.account, model.modelId].join(" · ") };
  }
  return <>
    <ModelRoute steps={[
      { role: proposal ? "Propose" : "Build", models: proposal ? [display(proposal)] :
        lead === "chat" && chatLead ? [{ source: chatLead.source, name: chatLead.modelId,
          assignment: chatLead.source === "anthropic" ? "Native · Anthropic" : undefined,
          account: activeBuilder?.account, detail: activeBuilder?.label ?? chatLead.source + " · " + chatLead.modelId }] : [] },
      { role: "Review", models: reviewers.map((model, index) => {
        const job = targets[index]?.focus;
        return { ...display(model), assignment: job && focusLabel[job] };
      }) },
      { role: "Combine", models: synthesis ? [display(synthesis)] : [] },
    ]} />
    {targets.some(target => target.focus === "usability") && <p className="text-[var(--lc-color-text-secondary)]">
      UI review uses the shared text{lead === "chat" ? " and saved result" : ""}. It can’t open the app or verify its appearance.
    </p>}
    {suggestion.reviewFirst && !suggestion.freeBuilder && lead === "review" && <p className="text-amber-300">
      Reviews run first. When they finish, choose Build from reviews to confirm a builder in this chat.
    </p>}
    {priceBlocked && <p role="alert" className="text-amber-300">
      {blockedBuilder ? "This chat builder may be billed. Choose a public free proposal or a review without a build."
        : options.some(isPublicFree) ? "Choose only public free models for reviews, proposals and the final answer."
        : "No verified free model is available. Check your OpenCode Zen connection and refresh."}
    </p>}
    {planBlocked && <p role="alert">Switch to Build mode before running this implementation.</p>}
    {duplicate && <p role="alert">Choose each reviewer account and model only once.</p>}
    <details className="group/assignments min-w-0" open={duplicate || blockedBuilder || needsChoice || !reviewers.length || (lead === "chat" && !chatLead)}>
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1 text-blue-300">
        Edit assignments <ChevronDown size={13} className="group-open/assignments:rotate-180" />
      </summary>
      <div className="mt-3 grid min-w-0 grid-cols-1 gap-3">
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
    {lead === "chat" && <>
      <ChatBuilderPicker current={chatLead} builders={builders} expected={suggestion.builder}
        changing={changing} select={builder => void switchBuilder(builder)} />
      {changeFailed && <span role="alert">Couldn’t switch. Check the selected chat model and account.</span>}
    </>}
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="mr-1 text-zinc-400">Reviewers</span>
      {reviewers.map((model, index) => <div key={routeKey(model)} className="flex min-w-0 max-w-full items-center rounded-md border border-white/10 bg-white/5">
        <button type="button" className={button + " min-w-0 !border-0"}
        title={model.label + " · " + model.account} aria-label={"Remove " + model.label + " · " + model.account}
        onClick={() => setPicked(reviewers.filter(item => item !== model))}>
        <ProviderIcon providerId={icon(model.harness)} className="!size-4" />
        <span className="max-w-40 truncate">{targets[index]?.label}</span>
        <span className="max-w-24 truncate text-zinc-400">{model.account}</span><X className="shrink-0" size={12} /></button>
        <select aria-label={"Review focus for " + model.label + " · " + model.account}
          className="min-w-0 max-w-28 shrink-0 rounded-md bg-zinc-800 px-1 py-1.5 text-zinc-100"
          value={targets[index]?.focus ?? ""} onChange={event => {
            const choice = HarnessReviewFocusSchema.safeParse(event.target.value);
            setFocus(current => ({ ...current, [routeKey(model)]: choice.success ? choice.data : undefined }));
            setPermission(undefined);
          }}>
          <option value="">General</option>
          {HarnessReviewFocusSchema.options.map(value =>
            <option key={value} value={value}>{focusLabel[value]}</option>)}
        </select>
      </div>)}
      <span className="ml-auto text-zinc-500">{reviewers.length}/4</span>
    </div>
    {needsChoice && missing.map(({ token, focus: job, choices }, index) => {
      const available = choices.filter(model => model !== proposal && !reviewers.includes(model));
      const title = [token, job && focusLabel[job]].filter(Boolean).join(" · ");
      return <label key={token + index} className="flex min-w-0 flex-wrap items-center gap-2">
        <bdi className="font-medium">{title}</bdi>
        {available.length && reviewers.length < 4 ? <select aria-label={"Assign " + title}
          className="min-w-0 flex-1 basis-48 rounded-md bg-[var(--lc-color-surface-elevated)] px-2 py-1.5"
          value="" onChange={event => {
            const model = available.find(candidate => routeKey(candidate) === event.target.value);
            if (model) {
              setPicked([...reviewers, model]);
              setPermission(undefined);
            }
          }}>
          <option disabled value="">Choose model and account</option>
          {available.map(model => <option key={routeKey(model)} value={routeKey(model)}>
            {model.label} · {model.account}{isPublicFree(model) ? " · Free" : ""}
          </option>)}
        </select> : <span className="text-[var(--lc-color-text-secondary)]">
          {choices.length ? "Check selected reviewers" : "No matching connected model"}
        </span>}
      </label>;
    })}
    {needsChoice && <div className="flex flex-wrap items-center gap-2 text-amber-300">
      {differentBuilder && <span>The active chat model differs from your requested builder.</span>}
      {suggestion.overflow && <span>Choose up to four reviewers.</span>}
      {unresolved.length > 0 && <span>Choose a model and account for {unresolved.join(", ")}.</span>}
      {(reviewers.length > 0 || proposal) &&
        <button type="button" className="underline" onClick={() => confirmSelection(selection)}>Use only selected agents</button>}
    </div>}
    <details open={!reviewers.length} className="group min-w-0">
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1 text-blue-400">Choose reviewers <ChevronDown size={13} /></summary>
      <p className="mt-2 text-zinc-400">Mention a model in your message, e.g. <code>@opus:opencode</code>, or choose below.</p>
      <input type="search" placeholder="Search connected models and accounts" aria-label="Filter reviewers" value={search}
        className="my-2 w-full rounded-md bg-white/5 px-2 py-1.5" onChange={event => setSearch(event.target.value)} />
      <div className="grid max-h-36 min-w-0 grid-cols-1 overflow-y-auto">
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
    <TeamProfiles options={options} />
    {reviewers.length > 0 && <label className="flex min-w-0 items-center gap-2">
      <span className="shrink-0 text-zinc-400">Final answer</span>
      {synthesis && <ProviderIcon providerId={icon(synthesis.harness)} />}
      <select className="min-w-0 flex-1 rounded-lg bg-zinc-800 px-2 py-2 text-zinc-100"
        value={summaryKey} onChange={event => setSummaryKey(event.target.value)}>
        <option value="">Keep reviews separate</option>
        <optgroup label="Combine after all reviews succeed">
          {options.map(model => <option key={routeKey(model)} value={routeKey(model)}>{model.label} · {model.account}</option>)}
        </optgroup>
      </select>
    </label>}
      </div>
    </details>
    {synthesis && <p className="text-zinc-400">
      {synthesis.label} gets the request, shared context, {lead === "chat" ? "saved result, " : proposal ? "proposal, " : ""}
      and all reviews in one extra cloud call. If they don’t fit, the final answer will fail and reviews stay available.
    </p>}
    <HandoffPreview {...preview} disabled={sending} />
    {lead === "chat" ? <>
      {!canSendChat || !chatLead || !builderReady || changing ? <p className="text-amber-300">Choose a verified model and account before sending.</p> : <>
        <label className="flex items-start gap-2"><input type="checkbox" disabled={blockedBuilder} checked={approved} onChange={event => setPermission(event.target.checked ? share : undefined)} />
          <span>Run {chatLead.modelId} once{suggestion.freeReview ? " at its usual cost" : ""} and share the completed reply or saved patch and selected history with these cloud reviewers{synthesis ? " and the final answer model" : ""}.</span></label>
        <p className="text-zinc-400">Once the team appears in chat, reviews can continue in the cloud while you’re away.</p>
      </>}
    </> : <p className="text-zinc-400">{proposal ? "The lead drafts a proposal. Reviewers receive that same proposal." :
      "Each reviewer receives this request and the selected history."} Cloud agents here only return text.</p>}
    {sensitive && <p role="alert">Remove possible credentials from the request or shared history before sending.</p>}
    {tooLong && <p role="alert">Shorten the request or reduce shared history.</p>}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-zinc-400">{lead === "chat" ? "One chat turn + " : ""}{reviewers.length + (proposal ? 1 : 0) + (synthesis ? 1 : 0)} cloud calls · {freeRoutes ? "public free models only for cloud calls" : "connected accounts may be billed"}</span>
      <button type="button" className="inline-flex items-center gap-1 rounded-full bg-blue-600 px-3 py-2 font-medium text-white hover:bg-blue-500 disabled:opacity-40"
        disabled={!valid || sending} onClick={() => void launch()}>
        {lead === "chat" ? "Send and review" : proposal ? "Run team" : "Start reviews"}<ArrowRight size={14} />
      </button>
    </div>
  </>;
}
