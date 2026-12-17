import { ComposerWorkspaceBar, type ComposerWorkspaceBarProps } from "@legioncode/client-ui";

/** Native selection stays with Main's existing picker/token/grant owner. */
export function DesktopComposerWorkspaceBar({
  scopeKey,
  localMachine,
  projectName,
  renderProjectPicker,
  onChooseProject,
  projectUnavailableReason,
  disabledReason,
  active = true,
  onPlacementChange,
}: {
  scopeKey: string;
  localMachine: ComposerWorkspaceBarProps["localMachine"];
  projectName?: string;
  renderProjectPicker?: ComposerWorkspaceBarProps["renderProjectTrigger"];
  /** The existing host chooser reports command failures through its own notice. */
  onChooseProject?: () => void;
  projectUnavailableReason?: string;
  disabledReason?: string;
  active?: boolean;
  onPlacementChange?: (placement: "local" | "cloud") => void;
}) {
  return (
    <ComposerWorkspaceBar
      scopeKey={scopeKey}
      localMachine={localMachine}
      project={{
        label: projectName ?? "No project",
        onOpen: onChooseProject,
        unavailableReason: projectUnavailableReason ?? disabledReason,
      }}
      renderProjectTrigger={renderProjectPicker}
      placement="local"
      onPlacementChange={onPlacementChange}
      placementOptions={[
        { value: "cloud", ...(!onPlacementChange ? { unavailableReason: "Cloud execution is unavailable in this Desktop session." } : {}) },
        { value: "local", unavailableReason: disabledReason },
      ]}
      disabledReason={!active ? "This view is inactive." : undefined}
    />
  );
}
