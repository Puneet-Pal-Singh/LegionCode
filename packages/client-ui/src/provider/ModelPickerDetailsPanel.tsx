import type { ModelPickerModel as ProviderModelOption } from "./modelPickerTypes.js";
import { cn } from "../classnames.js";
import { formatModelDisplayName } from "./modelDisplayName.js";

export interface ModelPickerDetailsPanelProps {
  model: ProviderModelOption;
  providerName: string;
  side?: "left" | "right";
  topPx?: number;
}

export function ModelPickerDetailsPanel({
  model,
  providerName,
  side,
  topPx = 0,
}: ModelPickerDetailsPanelProps) {
  const inputs = Object.entries(model.inputModalities ?? {})
    .filter(([, supported]) => supported)
    .map(([name]) => name)
    .join(", ");
  const reasoning = model.capabilities?.supportsReasoning
    ? "Allows reasoning"
    : model.capabilities?.supportsReasoning === false
      ? "No reasoning"
      : "Not published";

  const details = (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1.5">
      <ModelDetail label={side ? "Model" : "Model ID"} value={side ? formatModelDisplayName(model) : model.id} />
      <ModelDetail label="Provider" value={providerName} />
      <ModelDetail label="Inputs" value={inputs || "Not published"} />
      <ModelDetail label="Reasoning" value={reasoning} />
      <ModelDetail
        label="Context"
        value={model.contextWindow?.toLocaleString() ?? "Not published"}
      />
    </dl>
  );

  if (!side) return <div className="mt-2">{details}</div>;

  return (
    <div
      data-testid="model-picker-details"
      data-model-picker-attachment={side}
      data-model-picker-anchor-top={topPx}
      className={cn(
        "ui-surface-popover pointer-events-none absolute z-10 max-h-[calc(100vh-24px)] w-64 max-w-[calc(100vw-24px)] overflow-y-auto p-3 text-sm",
        side === "right" ? "left-full ml-2" : "right-full mr-2",
      )}
      style={{ top: `${topPx}px` }}
    >
      {details}
    </div>
  );
}

function ModelDetail({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt className="text-xs lc-dialog-muted">{label}</dt>
      <dd
        className="break-words text-right font-medium text-[var(--lc-color-text-primary)]"
        title={value}
      >
        {value}
      </dd>
    </>
  );
}
