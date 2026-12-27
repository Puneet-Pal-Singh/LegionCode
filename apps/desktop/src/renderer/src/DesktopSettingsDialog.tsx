import { DesktopPreferences } from "./DesktopPreferences";
import { DesktopEntireSettings } from "./DesktopEntireSettings";
import {
  type SettingsSection,
  type SharedSettingsDialogProps,
  type ModelPickerHarness,
} from "@legioncode/client-ui";
import type { AppServerClient } from "@legioncode/sdk";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Thread } from "@repo/platform-protocol";
import type { DesktopBuildInfo } from "../../shared/desktop-api";
import { DesktopAgentSettings, type DesktopAgentSettingsProps } from "./DesktopAgentSettings";
import { DesktopArchivedSettings } from "./DesktopArchivedSettings";
import { useDesktopProviderSettings } from "./useDesktopProviderSettings";


interface Props {
  cloudProject?: Extract<SharedSettingsDialogProps["environment"], { kind: "cloud" }>["project"];
  localModels?: readonly ModelPickerHarness[];
  deviceAgent?: DesktopAgentSettingsProps["deviceAgent"];
  localAgents?: DesktopAgentSettingsProps["localAgents"];
  open: boolean;
  onChooseRepository: () => void;
  onClose: () => void;
  client: AppServerClient | null;
  ready: boolean;
  harnessScope: DesktopAgentSettingsProps["harnessScope"];
  build: DesktopBuildInfo;
  initialSection?: SettingsSection;
  onChooseWorkspace?: () => void;
  onOpenCloud?: () => void;
  onBrowseWorktrees?: () => void;
  onUnarchiveThread?: (threadId: Thread["id"]) => Promise<void>;
}

export function DesktopSettingsDialog({
  localModels,
  cloudProject,
  open,
  deviceAgent,
  localAgents,
  onChooseRepository,
  onClose,
  client,
  ready,
  harnessScope,
  initialSection = "general",
  onUnarchiveThread,
  onChooseWorkspace,
  onOpenCloud,
  onBrowseWorktrees,
  build,
}: Props) {
  const currentHarnessScope =
    ready && harnessScope?.client === client ? harnessScope : null;
  const provider = useDesktopProviderSettings(ready ? client : null, open);
  const [closeRequested, setCloseRequested] = useState(false);
  const requestClose = useCallback(() => {
    if (provider.visibilityBusy) setCloseRequested(true);
    else onClose();
  }, [provider.visibilityBusy, onClose]);
  // Closing invalidates the local preference scope and refreshes the composer.
  useEffect(() => {
    if (!closeRequested || (open && provider.visibilityBusy)) return;
    setCloseRequested(false);
    if (open && !provider.visibilitySaveError) onClose();
  }, [closeRequested, open, provider.visibilityBusy, provider.visibilitySaveError, onClose]);
  const [harnessContainer] = useState(() => document.createElement("div"));
  const harnessSlot = useRef<HTMLDivElement | null>(null);
  const [harnessAttached, setHarnessAttached] = useState(false);
  const mountHarnessSettings = useCallback(
    (slot: HTMLDivElement | null) => {
      if (slot) {
        slot.appendChild(harnessContainer);
      } else if (harnessContainer.parentNode === harnessSlot.current) {
        harnessContainer.remove();
      }
      harnessSlot.current = slot;
      setHarnessAttached(Boolean(slot?.isConnected));
    },
    [harnessContainer],
  );
  const harnessKey = JSON.stringify([
    currentHarnessScope?.workspaceId,
    currentHarnessScope?.environmentId,
    currentHarnessScope?.grantedAt,
  ]);
  return (
    <>
      {createPortal(
        <DesktopAgentSettings
          active={harnessAttached && open}
          build={build}
          provider={provider}
          deviceAgent={deviceAgent}
          localAgents={localAgents}
          harnessScope={currentHarnessScope}
          requestClose={requestClose}
          onChooseWorkspace={onChooseWorkspace}
        />,
        harnessContainer,
      )}
      <DesktopPreferences
        localModels={localModels}
        isOpen={open}
        onClose={requestClose}
        initialSection={initialSection}
        provider={provider}
        agentConnections={<div ref={mountHarnessSettings} />}
        generalScopeDescription="Model visibility is saved for this workspace, or on this device when no workspace is open."
        environment={{ kind: "local", project: cloudProject,
          chooseRepository: onChooseRepository, openCloud: onOpenCloud }}
        onBrowseWorktrees={onBrowseWorktrees}
        archivedContent={
          <DesktopArchivedSettings
            client={client}
            ready={ready && open}
            onUnarchiveThread={onUnarchiveThread}
          />
        }
        hooksContent={
          <DesktopEntireSettings key={harnessKey} scope={currentHarnessScope}
            projectName={currentHarnessScope?.projectName} />
        }
      />
    </>
  );
}
