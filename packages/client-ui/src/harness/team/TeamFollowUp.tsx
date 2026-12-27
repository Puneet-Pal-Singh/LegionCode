import { useId, useRef, useState } from "react";
import { CornerDownRight } from "lucide-react";
import type { HarnessTeamTarget } from "@legioncode/sdk";
import { HarnessTeamCommandSchema, MAX_HARNESS_TEAM_RUNS } from "@repo/platform-protocol";
import type { TeamSession } from "./TeamSession.js";
import { captureTarget, requiresFreeReview, routeKey } from "./assignments.js";
import { useTeamCatalog } from "./useTeamCatalog.js";
import { containsCredential } from "./reviewSource.js";

interface Props {
  team: TeamSession;
  target: HarnessTeamTarget;
  context: string;
  replyTo: { runId: string; childId: string };
  blocked: boolean;
}

export function TeamFollowUp({ team, target, context, replyTo, blocked }: Props) {
  const [open, setOpen] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const toggle = useRef<HTMLButtonElement>(null);
  const panel = useId();
  const { scope, runs } = team.snapshot();
  const catalog = useTeamCatalog(open ? team.owner.client : undefined, scope);
  const [choice, setChoice] = useState(routeKey(target));
  const recipient = catalog.options.find(option => routeKey(option) === choice);
  const remaining = 31_000 - context.length - prompt.length;
  const problem = runs.length >= MAX_HARNESS_TEAM_RUNS ? "Team history is full. Start a new conversation." :
    (target.publicFree || requiresFreeReview(prompt)) && !recipient?.publicFree ? "Select a public free model for this follow-up." :
    context.length > 24_000 ? "This quoted result exceeds the 24,000 character context limit." :
    remaining < 0 ? "Shorten your question by " + -remaining + " characters." :
    containsCredential(prompt, context) ? "Remove possible credentials before sending." : "";
  const disabled = !recipient || blocked || sending || !!problem || !prompt.trim();

  function close() {
    setChoice(routeKey(target));
    setOpen(false);
    setPrompt("");
    setError("");
    requestAnimationFrame(() => toggle.current?.focus());
  }

  async function start() {
    if (disabled || !recipient) return;
    const command = HarnessTeamCommandSchema.safeParse({
      type: "start", runId: crypto.randomUUID(), prompt, lead: captureTarget(recipient), context, replyTo, reviewers: [],
    });
    if (!command.success) {
      setError("This request is invalid. Check the model and question.");
      return;
    }
    setError("");
    setSending(true);
    try {
      const accepted = await team.command(command.data);
      // An unconfirmed request now belongs to TeamSession's same-ID retry flow.
      if (accepted || team.snapshot().uncertain === command.data) close();
      else setError("Couldn’t start this run. Check agent activity before trying again.");
    } finally {
      setSending(false);
    }
  }

  return <div className="text-xs text-[var(--lc-color-text-secondary)]">
    <button ref={toggle} type="button" className="inline-flex min-h-8 items-center gap-1.5 rounded-md px-2 hover:bg-[var(--lc-color-surface-elevated)] focus-visible:outline-2"
      aria-expanded={open} aria-controls={panel} disabled={sending} onClick={() => setOpen(value => !value)}>
      <CornerDownRight size={13} /> Follow up
    </button>
    <div id={panel} hidden={!open}>
      {open && <div className="mt-1 space-y-2 rounded-lg border border-[var(--lc-color-border-subtle)] p-3">
        <p className="font-medium text-[var(--lc-color-text-primary)]">Follow up on {target.label}</p>
        <label className="flex min-w-0 items-center gap-2">
          Ask
          <select className="min-w-0 flex-1 rounded-md bg-[var(--lc-color-background)] px-2 py-1.5"
            value={choice} disabled={sending || catalog.loading} onChange={event => setChoice(event.target.value)}>
            {!recipient && <option disabled value={choice}>{catalog.loading ? "Checking connected models…" : "Choose an available model"}</option>}
            {catalog.options.map(option => <option key={routeKey(option)} value={routeKey(option)}>
              {option.label} · {option.account}
            </option>)}
          </select>
        </label>
        {!catalog.loading && (!recipient || catalog.failures.length > 0) && <p role="status">
          Some models are unavailable. <button type="button" className="underline" disabled={sending} onClick={catalog.refresh}>Refresh</button>
        </p>}
        <p>One text-only cloud call may bill the selected account. Only your question and the reply below are shared. No tools or other history.</p>
        <details>
          <summary className="cursor-pointer">Quoted reply · {context.length.toLocaleString()} characters</summary>
          <pre tabIndex={0} className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap font-sans">{context}</pre>
        </details>
        <textarea aria-label={recipient ? "Follow-up question for " + recipient.label + " · " + recipient.account : "Follow-up question"} rows={3} value={prompt} readOnly={sending}
          onChange={event => { setPrompt(event.target.value); setError(""); }} placeholder="Ask about this result…"
          className="block w-full resize-y rounded-lg bg-[var(--lc-color-background)] p-2 text-sm text-[var(--lc-color-text-primary)] focus-visible:outline-2" />
        {(problem || error) && <p role="status">{problem || error}</p>}
        {blocked && !sending && <p>Wait for team activity to finish and delivery to be confirmed.</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" disabled={sending} className="min-h-8 rounded-md px-2 focus-visible:outline-2" onClick={close}>Cancel</button>
          <button type="button" disabled={disabled} onClick={() => void start()}
            className="min-h-8 rounded-md bg-[var(--lc-color-text-primary)] px-3 font-medium text-[var(--lc-color-background)] focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-50">
            {sending ? "Starting…" : "Start new run"}
          </button>
        </div>
      </div>}
    </div>
  </div>;
}
