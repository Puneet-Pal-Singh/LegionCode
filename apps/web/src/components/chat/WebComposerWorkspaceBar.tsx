import { ComposerWorkspaceBar, type ComposerWorkspaceBarProps } from "@legioncode/client-ui";

interface WebComposerWorkspaceBarProps {
  scopeKey: string;
  environments?: ComposerWorkspaceBarProps["environments"];
  onDestination?: ComposerWorkspaceBarProps["onDestination"];
  projectless?: boolean;
  branchControl?: ComposerWorkspaceBarProps["branchControl"];
  projectName?: string;
  onProjectClick?: () => void;
  renderProjectTrigger?: ComposerWorkspaceBarProps["renderProjectTrigger"];
  projectUnavailableReason?: string;
  disabledReason?: string;
}

/** Cloud is the actual Web execution host; setup remains unavailable without a port. */
export function WebComposerWorkspaceBar({
  scopeKey,
  environments,
  onDestination,
  projectless,
  branchControl,
  projectName,
  onProjectClick,
  renderProjectTrigger,
  projectUnavailableReason,
  disabledReason,
}: WebComposerWorkspaceBarProps) {
  return (
    <ComposerWorkspaceBar
      scopeKey={scopeKey}
      environments={environments}
      onDestination={onDestination}
      projectless={projectless}
      branchControl={branchControl}
      project={{
        label: projectName || "Choose project",
        onOpen: onProjectClick,
        unavailableReason: projectUnavailableReason,
      }}
      renderProjectTrigger={renderProjectTrigger}
      placement="cloud"
      placementOptions={[{ value: "cloud" }]}
      disabledReason={disabledReason}
    />
  );
}
