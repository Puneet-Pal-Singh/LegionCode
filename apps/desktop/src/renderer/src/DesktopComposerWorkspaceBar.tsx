import { ComposerWorkspaceBar } from "@legioncode/client-ui";
import { RotateCw } from "lucide-react";

/** Native selection stays with Main's existing picker/token/grant owner. */
export function DesktopComposerWorkspaceBar({
  scopeKey,
  projectName,
  onChooseProject,
  projectUnavailableReason,
  disabledReason,
  active = true,
  onPlacementChange,
  recovery,
}: {
  scopeKey: string;
  projectName?: string;
  /** The existing host chooser reports command failures through its own notice. */
  onChooseProject?: () => void;
  projectUnavailableReason?: string;
  disabledReason?: string;
  active?: boolean;
  onPlacementChange?: (placement: "local" | "cloud") => void;
  recovery?: { label: string; retry: () => void };
}) {
  const bar = (
    <ComposerWorkspaceBar
      scopeKey={scopeKey}
      project={{
        label: projectName ?? "Choose project",
        onOpen: onChooseProject,
        unavailableReason: projectUnavailableReason ?? disabledReason,
      }}
      placement="local"
      onPlacementChange={onPlacementChange}
      placementOptions={[
        { value: "local", unavailableReason: disabledReason },
        { value: "cloud", ...(!onPlacementChange ? { unavailableReason: "Cloud execution is unavailable in this Desktop session." } : {}) },
      ]}
      disabledReason={!active ? "This view is inactive." : undefined}
    />
  );
  if (!active || !recovery) return bar;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {bar}
      <button
        type="button"
        aria-label={recovery.label}
        title={recovery.label}
        onClick={recovery.retry}
        className="rounded-md p-1.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
      >
        <RotateCw size={15} aria-hidden="true" />
      </button>
    </div>
  );
}
