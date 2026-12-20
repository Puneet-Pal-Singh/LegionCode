interface ThinkingIndicatorProps {
  label?: string;
}

export function ThinkingIndicator({
  label = "Thinking",
}: ThinkingIndicatorProps) {
  return (
    <div className="min-h-10 py-2 text-[length:var(--lc-text-body)] leading-6" role="status">
      <span className="turn-lifecycle-shimmer">{label}</span>
    </div>
  );
}
