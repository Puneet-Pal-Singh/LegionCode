import { ComposerWorkspaceBar, type ComposerWorkspaceBarProps } from "@legioncode/client-ui";

interface WebComposerWorkspaceBarProps {
  scopeKey: string;
  environments?: ComposerWorkspaceBarProps["environments"];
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
      branchControl={branchControl}
      project={{
        label: projectName || "Choose project",
        onOpen: onProjectClick,
        unavailableReason: projectUnavailableReason,
      }}
      renderProjectTrigger={renderProjectTrigger}
      placement="cloud"
      placementOptions={[
        {
          value: "local",
          unavailableReason: "Local execution is unavailable in the web app.",
        },
        { value: "cloud" },
      ]}
      disabledReason={disabledReason}
    />
  );
}
