import { useContext } from "react";
import {
  ComposerSettingsSection, SharedSettingsDialog, updateComposerPreferences, useComposerPreferences,
  type SharedSettingsDialogProps,
} from "@legioncode/client-ui";
import { DesktopSettingsScope } from "./DesktopSettingsScope";
import { DesktopMcpSettings } from "./DesktopMcpSettings";
import { DesktopSkillsSettings } from "./DesktopSkillsSettings";
import { DesktopStorageSettings } from "./DesktopStorageSettings";
import { DesktopBrowserSettings } from "./DesktopBrowserSettings";
import { restoreBrowserPreferences } from "./browserPreferences";
import { useProjectNavigation } from "./DesktopProjectNavigation";

type WorkspacePanels = Pick<SharedSettingsDialogProps,
  "isOpen" | "onClose" | "initialSection" | "provider" | "localModels" | "generalScopeDescription" |
  "environment" | "onBrowseWorktrees" | "agentConnections" | "archivedContent" | "hooksContent">;

export function DesktopPreferences(props: WorkspacePanels) {
  const { client, workspace, commandExecution, worktreesAvailable } = useContext(DesktopSettingsScope);
  const preferences = useComposerPreferences();
  const navigation = useProjectNavigation();
  const browse = props.environment?.kind === "cloud" && worktreesAvailable && workspace
    ? () => navigation.open("local", { kind: "worktrees", id: workspace.workspaceId, grant: workspace.grantedAt })
    : props.onBrowseWorktrees;
  return <SharedSettingsDialog {...props}
    gitAvailable terminalAvailable
    commandExecution={commandExecution}
    onBrowseWorktrees={browse ?? null}
    storageContent={<DesktopStorageSettings client={client} />}
    browserContent={<DesktopBrowserSettings />}
    onRestoreBrowser={restoreBrowserPreferences}
    composerSettings={<ComposerSettingsSection preferences={preferences} onChange={updateComposerPreferences} />}
    mcpContent={<DesktopMcpSettings
      key={JSON.stringify([workspace?.workspaceId, workspace?.grantedAt])}
      project={workspace ? { id: workspace.workspaceId, name: workspace.displayName || "Current project" } : undefined}
    />}
    skillsContent={<DesktopSkillsSettings client={client} workspace={workspace} />}
  />;
}
