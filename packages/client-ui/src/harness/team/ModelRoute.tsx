import { ArrowRight } from "lucide-react";
import { ProviderIcon } from "../../provider/ProviderIcon.js";

type Step = { role: string; models: { source: string; name: string; detail: string; account?: string; assignment?: string }[] };

export function ModelRoute({ steps }: { steps: Step[] }) {
  const visible = steps.filter(step => step.models.length);
  if (!visible.length) return null;
  return <ol aria-label="Model sequence" className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5 text-xs">
    {visible.map(({ role, models }, index) => <li key={role} className="flex min-w-0 flex-wrap items-center gap-1.5">
      {index > 0 && <ArrowRight aria-hidden size={13} className="shrink-0 text-zinc-500" />}
      <span className="text-zinc-400">{role}</span>
      {models.map(({ source, name, detail, account, assignment }, i) =>
        <span key={i} title={detail} className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-md bg-[var(--lc-color-surface-elevated)] px-1.5 py-1">
          <ProviderIcon className="!size-4" providerId={source === "antigravity" ? "gemini" : source === "codex" ? "openai" : source} />
          <bdi className="max-w-40 truncate font-medium">{name}</bdi>
          {assignment && <span className="shrink-0 text-[var(--lc-color-text-secondary)]">· {assignment}</span>}
          {account && <bdi className="max-w-32 truncate text-[var(--lc-color-text-secondary)]">{account}</bdi>}
          <span className="sr-only">{detail}</span>
        </span>)}
    </li>)}
  </ol>;
}
