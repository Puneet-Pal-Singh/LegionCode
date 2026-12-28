import type { LocalTurnConfigurationOptions } from "@repo/platform-protocol";
import { CloudEnvironments, type EnvironmentGuard } from "../workspace/CloudEnvironments.js";
import { useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { ProviderSettingsPort } from "../provider/ProviderSettingsPort.js";
import { SavedProviderAccess } from "../provider/ProviderDialog.js";
import { CloudComputerSettings } from "./CloudEnvironmentDetails.js";
import { EnvironmentSettings, type SettingsEnvironment } from "./EnvironmentSettings.js";
import { useAppAccount } from "../account/AccountProvider.js";
import { AccountPanel } from "../account/AccountPanels.js";
import { LocalExecutionDetails } from "../environment/LocalExecutionDetails.js";
import { SettingsFrame } from "./SettingsFrame.js";
import { ProviderSettings } from "./ProviderSettings.js";
import { ModelSettings } from "./ModelSettings.js";
import type { ModelPickerHarness } from "../provider/ModelPickerPopover.js";
import { NewChatSettings } from "./NewChatSettings.js";
import { Preferences, Shortcuts, SettingsGeneralPanel } from "./PreferencePanels.js";
import { sections, type SettingsSection } from "./settingsCatalog.js";

export { SettingsGeneralPanel };
export type { SettingsSection };

export interface SharedSettingsDialogProps {
  isOpen: boolean;
  initialSection?: SettingsSection;
  onClose: () => void;
  provider: ProviderSettingsPort;
  localModels?: readonly ModelPickerHarness[];
  isProviderVisible?: (providerId: string) => boolean;
  generalContent?: ReactNode;
  environment?: SettingsEnvironment;
  storageContent?: ReactNode;
  browserContent?: ReactNode;
  onRestoreBrowser?: () => void;
  commandExecution?: LocalTurnConfigurationOptions["commandExecution"];
  terminalAvailable?: boolean;
  gitAvailable?: boolean;
  onBrowseWorktrees?: (() => void) | null;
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

const scopeHelp: Partial<Record<SettingsSection, string>> = {
  storage: "Open Settings → Storage in LegionCode Desktop to manage local caches, snapshots and exports.",
  browser: "Search, zoom and viewport preferences apply to the embedded browser in LegionCode Desktop.",
  terminal: "Open Settings → Terminal in LegionCode Desktop to configure terminal panes and local command access.",
  skills: "Open a local project in LegionCode Desktop to manage its installed skills, commands and plugins.",
};

function OpenSettings({
  initialSection = "general",
  onClose,
  provider,
  localModels,
  isProviderVisible = () => true,
  generalContent,
  environment,
  storageContent,
  browserContent,
  onRestoreBrowser,
  terminalAvailable,
  commandExecution,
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

  const cloudGuard: EnvironmentGuard = useRef(null);
  function leaveCloud(proceed: () => void) {
    if (cloudGuard.current) cloudGuard.current(proceed);
    else proceed();
  }
  function handleSectionSelect(next: SettingsSection, source?: string) {
    const select = () => {
      setSelected(undefined);
      setModelSource(source);
      setActiveSection(next);
    };
    if (next !== activeSection) leaveCloud(select);
    else select();
  }

  const available = (section: SettingsSection): boolean => {
    switch (section) {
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
      case "git": return Boolean(gitAvailable || account || environment?.kind === "cloud");
      case "terminal": return Boolean(terminalAvailable);
      case "storage": return Boolean(storageContent);
      case "browser": return Boolean(browserContent);
      default: return true;
    }
  };
  const chooseRepository = environment?.kind === "cloud" ? environment.chooseProject : environment?.chooseRepository;
  const section = activeSection;

  const project = environment?.project;
  return createPortal(
    <SettingsFrame active={section} available={available} view={selected ?? section}
      onSelect={handleSectionSelect} onClose={() => leaveCloud(onClose)} onRestoreBrowser={onRestoreBrowser}>
      {!available(section) ? <section className="lc-preference-group" role="status">
        <h3>{sections[section].title}</h3>
        <p className="lc-settings-note">{scopeHelp[section] ?? "Connect your account or open a project to manage these settings."}</p>
      </section> : <>
      {section === "general" && <>{generalContent}<SettingsGeneralPanel desktop={Boolean(browserContent)} /></>}
      {account && ["account", "privacy", "git"].includes(section) && <AccountPanel section={section}
        onChooseRepository={chooseRepository && (() => { onClose(); chooseRepository(); })} />}
      {section === "computer" && <CloudComputerSettings environment={environment}
        onProjects={() => handleSectionSelect("cloud")} />}
      {section === "cloud" && (project
        ? <CloudEnvironments project={project} settingsGuard={cloudGuard} />
        : environment ? <EnvironmentSettings environment={environment} onClose={onClose} />
          : <AccountPanel section="cloud" />)}
      {section === "git" && environment && project &&
        <EnvironmentSettings environment={environment} onClose={onClose} />}
      {section === "terminal" && commandExecution &&
        <details className="lc-preference-group">
          <summary className="cursor-pointer text-sm font-medium text-zinc-200">Local command access</summary>
          <LocalExecutionDetails commandExecution={commandExecution} />
        </details>}
      {section === "storage" && storageContent}
      {section === "browser" && browserContent}
      {section === "chat" && <NewChatSettings key={provider.credentialScopeKey} provider={provider}
        localModels={localModels} isVisible={isProviderVisible} onConnect={() => handleSectionSelect("connect")}
        onModels={() => handleSectionSelect("models")} />}
      {section === "shortcuts" && <Shortcuts skills={available("skills")} openChat={() => handleSectionSelect("chat")} />}
      {(section === "chat" || section === "handoffs" || section === "files" || section === "git" || section === "terminal" ||
        section === "appearance" || section === "notifications") &&
        <Preferences section={section} desktop={Boolean(browserContent)} composer={composerSettings} />}
      {section === "git" && onBrowseWorktrees !== undefined && <div className="lc-connection-heading">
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
      </>}
    </SettingsFrame>,
    document.body,
  );
}
