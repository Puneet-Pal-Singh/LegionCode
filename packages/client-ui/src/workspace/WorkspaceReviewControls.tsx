import type { Ref } from "react";
import { WorkspaceSidebarToggle } from "./WorkspaceSidebarToggle.js";

export function WorkspaceReviewControls({
  onToggleRightSidebar,
  toggleButtonRef,
}: {
  onToggleRightSidebar?: () => void;
  toggleButtonRef?: Ref<HTMLButtonElement>;
}) {
  return (
    <WorkspaceSidebarToggle
      side="right"
      expanded={false}
      label="Toggle right sidebar"
      onClick={onToggleRightSidebar}
      buttonRef={toggleButtonRef}
    />
  );
}
