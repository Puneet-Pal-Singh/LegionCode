import type { ContextBudgetSnapshot, UsageCostSnapshot } from "@legioncode/sdk";
import { formatCost, formatTokenCount, selectReportedTokens } from "./context-format.js";

interface ContextDetailsPanelProps {
  budget: ContextBudgetSnapshot;
  usage: UsageCostSnapshot | null;
  session: ContextSessionSnapshot;
}

export interface ContextSessionSnapshot {
  title: string;
  messageCount: number;
  userMessageCount: number;
  assistantMessageCount: number;
  createdAt: string;
  updatedAt: string;
}

export function ContextDetailsPanel({
  budget,
  usage,
  session,
}: ContextDetailsPanelProps) {
  const breakdown = buildContextBreakdown(budget);
  const reported = selectReportedTokens(usage);
  const estimatedContext = budget.measurementSource === "estimate";

  return (
    <div className="h-full overflow-y-auto px-6 py-7 text-sm text-zinc-300">
      <dl className="grid grid-cols-2 gap-x-8 gap-y-5">
        <Metric label="Session" value={session.title} />
        <Metric
          label="Messages"
          value={formatTokenCount(session.messageCount)}
        />
        <Metric label="Provider" value={budget.providerId} />
        <Metric label="Model" value={budget.modelId} />
        <Metric
          label="Context limit"
          value={formatTokenCount(budget.contextWindowLimit)}
        />
        <Metric
          label={estimatedContext ? "Estimated context input" : "Context input"}
          value={formatTokenCount(budget.tokensUsed)}
        />
        <Metric
          label={estimatedContext ? "Estimated usage" : "Usage"}
          value={`${Math.round(budget.utilizationPercent)}%`}
        />
        <Metric
          label={estimatedContext ? "Estimated tokens remaining" : "Tokens remaining"}
          value={formatTokenCount(budget.tokensRemaining)}
        />
        <Metric
          label="Provider input"
          value={formatOptional(reported.input)}
        />
        <Metric
          label="Last request estimate"
          value={formatOptional(usage?.requestEstimate?.inputTokens)}
        />
        <Metric
          label="Output tokens"
          value={formatOptional(reported.output)}
        />
        {usage?.reasoningTokens != null ? (
          <Metric
            label="Reasoning tokens"
            value={formatTokenCount(usage.reasoningTokens)}
          />
        ) : null}
        <Metric
          label="Cache read tokens"
          value={formatOptional(usage?.cachedInputTokens)}
        />
        <Metric
          label="Cache write tokens"
          value={formatOptional(usage?.cacheWriteTokens)}
        />
        <Metric
          label="User messages"
          value={formatTokenCount(session.userMessageCount)}
        />
        <Metric
          label="Assistant messages"
          value={formatTokenCount(session.assistantMessageCount)}
        />
        <Metric
          label={turnTokenLabel(usage)}
          value={formatOptional(usage?.cumulativeThreadTokens)}
        />
        <Metric
          label="Turn cost"
          value={formatOptionalCost(
            usage?.cumulativeThreadCost,
            usage?.currency,
          )}
        />
        <Metric
          label="Session created"
          value={formatTimestamp(session.createdAt)}
        />
        <Metric
          label="Last activity"
          value={formatTimestamp(session.updatedAt)}
        />
      </dl>

      <section className="mt-8 border-t border-zinc-800 pt-6">
        <div className="flex items-center justify-between gap-4">
          <h3 className="font-medium text-zinc-100">
            Estimated input breakdown
          </h3>
          <span className="text-zinc-400">
            {formatTokenCount(
              breakdown.reduce((total, item) => total + (item.tokens ?? 0), 0),
            )}{" "}
            tokens
          </span>
        </div>
        <div className="mt-3 flex h-2 overflow-hidden rounded-full bg-zinc-800">
          {breakdown.map((segment) => (
            <div
              key={segment.label}
              className={segment.color}
              style={{ width: `${segment.percent}%` }}
              title={`${segment.label}: ${formatOptional(segment.tokens)}`}
            />
          ))}
        </div>
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2 text-zinc-400">
          {breakdown.map((segment) => (
            <span key={segment.label} className="flex items-center gap-1.5">
              <span className={`size-2 rounded-full ${segment.color}`} />
              {segment.label} {formatOptional(segment.tokens)}
            </span>
          ))}
        </div>
        {budget.attachmentTokens ? (
          <p className="mt-3 text-zinc-400">
            Images account for about {formatTokenCount(budget.attachmentTokens)} input tokens.
            {" "}Compaction summarizes earlier text and keeps the images.
          </p>
        ) : null}
      </section>

      <p className="mt-8 border-t border-zinc-800 pt-5 text-zinc-500">
        Warning at {Math.round(budget.warningThresholdPercent)}%. Automatic
        compaction starts at{" "}
        {Math.round(budget.automaticCompactionThresholdPercent)}%.
      </p>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-zinc-500">{label}</dt>
      <dd className="mt-1 break-words font-medium text-zinc-100">{value}</dd>
    </div>
  );
}

function turnTokenLabel(usage: UsageCostSnapshot | null): string {
  if (usage?.measurementSource === "estimate") return "Turn tokens (estimated)";
  return usage && usage.cumulativeThreadTokens > usage.totalTokens
    ? "Turn tokens (may include estimates)"
    : "Turn tokens";
}

function formatOptional(value: number | null | undefined): string {
  return value == null ? "Unavailable" : formatTokenCount(value);
}

function formatOptionalCost(
  value: number | null | undefined,
  currency: string | undefined,
): string {
  return value == null ? "Unavailable" : formatCost(value, currency);
}

function formatTimestamp(value: string): string {
  const timestamp = new Date(value);
  if (Number.isNaN(timestamp.getTime())) return "Unavailable";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(timestamp);
}

interface ContextBreakdownSegment {
  label: string;
  tokens: number | null;
  percent: number;
  color: string;
}

function buildContextBreakdown(
  budget: ContextBudgetSnapshot,
): ContextBreakdownSegment[] {
  const known = [
    ["System", budget.systemTokens, "bg-cyan-400"],
    ["Conversation", budget.conversationTokens, "bg-orange-300"],
    ["Tools", budget.toolDefinitionTokens, "bg-violet-400"],
    ["Attachments", budget.attachmentTokens, "bg-emerald-400"],
    budget.skillTokens == null
      ? (["Repository", budget.repositoryContextTokens, "bg-blue-400"] as const)
      : (["Skills", budget.skillTokens, "bg-blue-400"] as const),
  ] as const;
  const knownTotal = known.reduce(
    (total, [, tokens]) => total + (tokens ?? 0),
    0,
  );
  return known.map(([label, tokens, color]) => ({
    label,
    tokens,
    percent: knownTotal ? ((tokens ?? 0) / knownTotal) * 100 : 0,
    color,
  }));
}
