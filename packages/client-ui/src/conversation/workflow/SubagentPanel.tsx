import { ArrowLeft, ChevronRight } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { outcome } from "./SubagentActivity.js";
import { SubagentMark } from "./SubagentMark.js";
import { useSubagentWorkspace, type Subagent } from "./SubagentWorkspace.js";

const providers = { native: "Native", codex: "Codex", opencode: "OpenCode" };

function Replies({ agent }: { agent: Subagent }) {
  const { report } = agent;
  const container = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    const node = container.current;
    if (node && follow.current) node.scrollTop = node.scrollHeight;
  }, [report.replies]);
  return (
    <div ref={container} tabIndex={0} role="region" aria-label="Subagent replies"
      className="min-h-0 flex-1 overflow-y-auto px-4 py-3 text-sm leading-6 [overflow-wrap:anywhere]"
      onScroll={({ currentTarget: node }) => {
        follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 32;
      }}>
      {report.parentEnded && <p className="mb-3 text-xs text-zinc-400">The parent run ended before a final status was reported.</p>}
      {report.replies.length ? report.replies.map(reply => (
        <article key={reply.id} className="border-b border-[var(--lc-color-border)] py-3 first:pt-0 last:border-0">
          <p className="whitespace-pre-wrap">{reply.text}</p>
          {reply.truncated && <p className="mt-2 text-xs text-zinc-400">Reply truncated</p>}
        </article>
      )) : <p className="text-zinc-400">{report.status === "working" ? "Waiting for a reply…" : "No reply reported."}</p>}
    </div>
  );
}

export function SubagentPanel({ visible }: { visible: boolean }) {
  const workspace = useSubagentWorkspace();
  const current = workspace?.agents.find(agent => agent.id === workspace.selected);
  const heading = useRef<HTMLHeadingElement>(null);
  const previous = useRef<string | undefined>(undefined);
  const returning = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!visible) return;
    const target = !current && previous.current ? returning.current : heading.current;
    target?.focus();
    previous.current = current?.id;
  }, [visible, current?.id, workspace?.request]);

  if (!current) return (
    <div className="h-full overflow-y-auto p-3">
      <h3 tabIndex={-1} ref={heading} className="px-2 py-3 text-sm font-medium">Subagents</h3>
      {!workspace?.agents.length && <p className="px-2 text-sm text-zinc-400">No subagents in this thread.</p>}
      {workspace?.agents.map(agent => (
        <button type="button" key={agent.id} ref={previous.current === agent.id ? returning : undefined}
          onClick={() => workspace.open(agent.id)}
          className="flex w-full items-center gap-3 rounded-xl px-2 py-3 text-left hover:bg-white/5">
          <SubagentMark name={agent.id} size={22} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm" title={agent.name}>{agent.name}</span>
            <span className="block truncate text-xs text-zinc-400">{outcome(agent)} · {providers[agent.report.provider]}</span>
          </span>
          <ChevronRight size={14} aria-hidden />
        </button>
      ))}
    </div>
  );

  const { report } = current;
  return (
    <section className="flex h-full min-w-0 flex-col" aria-label="Subagent details"
      onKeyDown={event => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        workspace?.back();
      }}>
      <header className="max-h-[45%] overflow-auto border-b border-[var(--lc-color-border)] p-3">
        <div className="flex items-center gap-2">
          <button type="button" aria-label="Back to subagents" onClick={workspace?.back}
            className="grid size-8 shrink-0 place-items-center rounded-lg hover:bg-white/5">
            <ArrowLeft size={16} />
          </button>
          <SubagentMark name={current.id} size={22} />
          <h3 ref={heading} tabIndex={-1} className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">{current.name}</h3>
        </div>
        <div className="mt-2 space-y-1 px-2 text-xs text-zinc-400 [overflow-wrap:anywhere]">
          <p role="status">{outcome(current)} · {providers[report.provider]}</p>
          {report.omittedReplyCount > 0 && (
            <p role="status">
              Showing the latest {report.replies.length} replies. {report.omittedReplyCount} earlier {report.omittedReplyCount === 1 ? "reply" : "replies"} omitted.
            </p>
          )}
          <p>Model · {report.reportedModel ?? "Not reported"} {report.reportedReasoningEffort}</p>
          {report.reportedAgentPath && <p>{report.title}</p>}
        </div>
      </header>
      <Replies key={current.id} agent={current} />
    </section>
  );
}
