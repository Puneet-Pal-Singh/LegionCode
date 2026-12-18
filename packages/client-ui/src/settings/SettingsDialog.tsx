import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { ProviderSettingsPort } from "../provider/ProviderSettingsPort.js";
import { SavedProviderAccess } from "../provider/ProviderDialog.js";
import { CloudEnvironmentDetails } from "./CloudEnvironmentDetails.js";
import { EnvironmentSettings, type SettingsEnvironment } from "./EnvironmentSettings.js";
import { useAppAccount } from "../account/AccountProvider.js";
import { AccountPanel } from "../account/AccountPanels.js";
import { SettingsFrame } from "./SettingsFrame.js";
import { ProviderSettings } from "./ProviderSettings.js";
import { ModelSettings } from "./ModelSettings.js";
import { Preferences, Shortcuts, SettingsGeneralPanel } from "./PreferencePanels.js";
import type { SettingsSection } from "./settingsCatalog.js";

export { SettingsGeneralPanel };
export type { SettingsSection };

export interface SharedSettingsDialogProps {
  isOpen: boolean;
  initialSection?: SettingsSection;
  onClose: () => void;
  provider: ProviderSettingsPort;
  isProviderVisible?: (providerId: string) => boolean;
  generalContent?: ReactNode;
  environment?: SettingsEnvironment;
  browserContent?: ReactNode;
  onRestoreBrowser?: () => void;
  terminalAvailable?: boolean;
  gitAvailable?: boolean;
  onBrowseWorktrees?: () => void;
  agentConnections?: ReactNode;
  agentSetupAvailable?: boolean;
  composerSettings?: ReactNode;
  archivedContent?: ReactNode;
  mcpContent?: ReactNode;
  skillsContent?: ReactNode;
  hooksContent?: ReactNode;
  generalScopeDescription?: string;
}

export function SharedSettingsDialog(props: SharedSettingsDialogProps) {
  return props.isOpen
    ? <OpenSettings key={props.initialSection ?? "general"} {...props} />
    : null;
}

function OpenSettings({
  initialSection = "general",
  onClose,
  provider,
  isProviderVisible = () => true,
  generalContent,
  environment,
  browserContent,
  onRestoreBrowser,
  terminalAvailable,
  gitAvailable,
  onBrowseWorktrees,
  agentConnections,
  agentSetupAvailable = Boolean(agentConnections),
  composerSettings,
  archivedContent,
  mcpContent,
  skillsContent,
  hooksContent,
  generalScopeDescription,
}: SharedSettingsDialogProps) {
  const account = useAppAccount();
  const [activeSection, setActiveSection] = useState(initialSection);
  const [selected, setSelected] = useState<string>();
  const [modelSource, setModelSource] = useState<string>();

  function handleSectionSelect(next: SettingsSection, source?: string) {
    setSelected(undefined);
    setModelSource(source);
    setActiveSection(next);
  }

  const available = (section: SettingsSection): boolean => {
    switch (section) {
      case "environment": return environment?.kind === "local";
      case "computer":
      case "cloud": return Boolean(environment || account);
      case "privacy":
      case "account": return Boolean(account);
      case "handoffs":
      case "agents": return Boolean(agentConnections);
      case "archived": return Boolean(archivedContent);
      case "mcp": return Boolean(mcpContent);
      case "skills": return Boolean(skillsContent);
      case "hooks": return Boolean(hooksContent);
      case "git": return Boolean(gitAvailable || account);
      case "terminal": return Boolean(terminalAvailable);
      case "browser": return Boolean(browserContent);
      default: return true;
    }
  };
  // Preserve links to the old environment page in hosted workspaces.
  const chooseRepository = environment?.kind === "cloud" ? environment.chooseProject : environment?.chooseRepository;
  const requested = activeSection === "environment" && environment?.kind === "cloud" ? "cloud" : activeSection;
  const section = available(requested) ? requested : "general";

  return createPortal(
    <SettingsFrame active={section} available={available} view={selected ?? section}
      onSelect={handleSectionSelect} onClose={onClose} onRestoreBrowser={onRestoreBrowser}>
      {section === "general" && <>{generalContent}<SettingsGeneralPanel /></>}
      {account && ["account", "privacy", "cloud", "git"].includes(section) && <AccountPanel section={section}
        onChooseRepository={chooseRepository && (() => { onClose(); chooseRepository(); })} />}
      {section === "computer" && <>
        <p className="mb-6 text-sm text-zinc-400">Each Cloud run starts in an isolated Linux workspace. Published environments restore the files you prepared there.</p>
        {environment?.kind === "cloud" && environment.project?.client.initialize
          ? <CloudEnvironmentDetails check={environment.project.client.initialize} initial={environment.status} />
          : <div className="lc-catalog-row">Open a Cloud project to check the connection.</div>}
        <div className="lc-catalog-row"><div className="lc-connection-label">
          <strong>Included development tools</strong>
          <small>Node.js 22, npm, TypeScript, Python 3, pip, GCC, Git, GitHub CLI, ripgrep and jq</small>
        </div></div>
        <div className="lc-catalog-row"><div className="lc-connection-label">
          <strong>Workspace storage</strong>
          <small>Install dependencies inside the checkout. System packages, home directories and running processes are outside the snapshot.</small>
        </div><button type="button" className="lc-key-action" onClick={() => handleSectionSelect("cloud")}>Manage environments</button></div>
      </>}
      {section === "cloud" && <>
        {environment?.kind === "cloud" ? <EnvironmentSettings environment={environment}
          onSelect={handleSectionSelect} onClose={onClose} /> : <div className="lc-catalog-row">
          <div className="lc-connection-label"><strong>Cloud workspace</strong>
            <small>Open Cloud to manage a project, its starting branch and its coding agents. Device keys stay local unless you choose to copy one.</small>
          </div>
          {environment?.openCloud && <button type="button" className="lc-key-action"
            onClick={() => { onClose(); environment.openCloud?.(); }}>Open Cloud</button>}
        </div>}
        <Preferences section="cloud" desktop={Boolean(browserContent)} />
      </>}
      {section === "environment" && environment && <EnvironmentSettings environment={environment}
        onSelect={handleSectionSelect} onClose={onClose} />}
      {section === "browser" && browserContent}
      {section === "shortcuts" && <Shortcuts skills={available("skills")} openChat={() => handleSectionSelect("chat")} />}
      {(section === "chat" || section === "handoffs" || section === "files" || section === "git" || section === "terminal" ||
        section === "appearance" || section === "notifications") &&
        <Preferences section={section} desktop={Boolean(browserContent)} composer={composerSettings} />}
      {section === "git" && terminalAvailable && <div className="lc-connection-heading">
        <p className="lc-settings-note">{onBrowseWorktrees ? "Open another worktree with saved access." : "Open a local Git project to browse linked worktrees."}</p>
        <button type="button" className="lc-key-action" disabled={!onBrowseWorktrees}
          onClick={() => { onClose(); onBrowseWorktrees?.(); }}>Browse worktrees</button>
      </div>}
      {(section === "connect" || section === "models") && <>
        {provider.status === "error" && provider.error && <p className="lc-settings-note" role="alert">{provider.error}</p>}
        <SavedProviderAccess access={provider.savedProviderAccess} />
      </>}
      {section === "connect" && <ProviderSettings key={provider.credentialStorage} provider={provider}
        onChooseProject={environment?.kind === "cloud" && chooseRepository ? () => {
          onClose();
          chooseRepository();
        } : undefined}
        isVisible={isProviderVisible} selected={selected} onSelect={setSelected}
        onOpenCloud={environment?.kind === "local" && environment.openCloud
          ? () => { onClose(); environment.openCloud?.(); } : undefined}
        onAgents={agentSetupAvailable && agentConnections ? () => handleSectionSelect("agents") : undefined}
        onModels={id => handleSectionSelect("models", id)} />}
      {(section === "agents" || section === "models") && provider.status === "idle" &&
        environment?.kind === "cloud" && chooseRepository && <button type="button" className="lc-key-action"
          onClick={() => { onClose(); chooseRepository(); }}>Choose Cloud project</button>}
      {section === "models" && <ModelSettings key={modelSource ?? "all"} provider={provider}
        initialProvider={modelSource} isVisible={isProviderVisible} scope={generalScopeDescription}
        onProviders={() => handleSectionSelect("connect")} />}
      {section === "agents" && agentConnections}
      {section === "archived" && archivedContent}
      {section === "mcp" && mcpContent}
      {section === "skills" && skillsContent}
      {section === "hooks" && hooksContent}
    </SettingsFrame>,
    document.body,
  );
}
