import { WorkspaceToast } from "@legioncode/client-ui";

export interface WorkspaceNotice {
  message: string;
  action?: "folder" | "bootstrap" | "threads" | "projects" | "selection";
}

/** Dismissal affects presentation only. Workspace authority stays with the server. */
export function DesktopWorkspaceToast<Action extends string = NonNullable<WorkspaceNotice["action"]>>({ notice, onAction, onDismiss }: {
  notice: { message: string; action?: Action };
  onAction: (action: Action) => void;
  onDismiss: () => void;
}) {
  const { message, action } = notice;
  return <WorkspaceToast message={message} onDismiss={onDismiss}
    action={action ? { label: action === "folder" ? "Choose folder" : "Retry", run: () => onAction(action) } : undefined} />;
}
