import { SUBAGENT_MESSAGE_MAX_CHARS as limit } from "@repo/platform-protocol";
import { ArrowUp, LoaderCircle, RotateCcw } from "lucide-react";
import { useId, useRef } from "react";
import { useWorkerCommands, type Subagent } from "./SubagentWorkspace.js";

export function CloudChildComposer({ agent }: { agent: Subagent }) {
  const commands = useWorkerCommands();
  const hint = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  if (!commands || commands.id !== agent.id) return null;

  const { draft, busy, delivery } = commands;
  const remaining = limit - draft.length;
  const disabled = busy || !draft.trim() || remaining < 0;
  const retry = delivery === "error";
  const Icon = delivery === "pending" ? LoaderCircle : retry ? RotateCcw : ArrowUp;
  const action = retry ? "Retry message to " : "Send message to ";

  return (
    <form className="max-h-[45%] shrink-0 overflow-y-auto p-3 pt-1"
      aria-label={"Message " + agent.name}
      onSubmit={event => {
        event.preventDefault();
        if (disabled) return;
        input.current?.focus();
        void commands.send();
      }}>
      <div className="rounded-2xl border border-[var(--lc-color-border)] bg-white/[0.035] p-2 focus-within:border-zinc-500">
        <textarea ref={input} rows={2} value={draft} readOnly={busy}
          aria-label={"Message " + agent.name} aria-describedby={hint} aria-invalid={remaining < 0}
          placeholder={"Message " + agent.name + "…"}
          className="block max-h-36 w-full resize-none bg-transparent px-1.5 py-1 text-sm leading-5 outline-none placeholder:text-zinc-400 [field-sizing:content]"
          onChange={event => commands.edit(event.currentTarget.value)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
              event.stopPropagation();
              return;
            }
            if (event.key !== "Enter" || event.shiftKey || event.altKey) return;
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat && !disabled) event.currentTarget.form?.requestSubmit();
          }} />
        <div className="mt-1 flex items-center gap-2 pl-1.5 text-xs text-zinc-400">
          <span id={hint} className="min-w-0 flex-1">
            {remaining < 0 ? <span role="alert" className="text-amber-300">Remove {-remaining} characters</span>
              : remaining <= 200 ? remaining + " characters left"
              : "Enter to send · Shift+Enter for a new line"}
          </span>
          <button type="submit" disabled={disabled} aria-label={action + agent.name} title={action + agent.name}
            className="grid size-8 shrink-0 place-items-center rounded-full bg-zinc-100 text-zinc-950 hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-300 disabled:opacity-40">
            <Icon size={17} aria-hidden className={delivery === "pending" ? "motion-safe:animate-spin" : undefined} />
          </button>
        </div>
      </div>
      {retry && <p role="alert" className="mt-2 px-1 text-xs text-amber-300">
        Delivery unconfirmed. Retry to send the same message.
      </p>}
      <div role="status" className="px-1 text-xs text-zinc-400 empty:hidden">
        {delivery === "pending" ? "Sending…" : delivery === "queued" ? "Message queued · application unconfirmed"
          : delivery === "applied" ? "Message applied"
          : delivery === "uncertain" ? "Application unconfirmed. Do not resend."
          : delivery === "cancelled" ? "Message cancelled before dispatch" : null}
      </div>
    </form>
  );
}
