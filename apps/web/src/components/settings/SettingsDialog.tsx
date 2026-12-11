import { useCallback, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  HarnessConnectionSettings,
  OpenCodeGoAllowance,
  SharedSettingsDialog,
  type HarnessConnectionLoader,
  type HarnessConnectionSettingsProps,
} from "@legioncode/client-ui";
import { useProviderStore } from "../../hooks/useProviderStore.js";
import type { SettingsSection } from "../../lib/settings-dialog-events.js";
import { resolveWebProviderProductPolicy } from "../../lib/provider-product-policy";
import { canShowProviderInPrimaryUi } from "@repo/shared-types";
import type { AppServerClient, HookSettingsAuditReadModel } from "@legioncode/sdk";
import { providerSettingsAdapter } from "../provider/providerSettingsAdapter";
import { ComposerSettingsSection } from "./ComposerSettingsSection";
import { ArchivedChatsSettings } from "./ArchivedChatsSettings";
import { HooksSettingsPanel } from "./HooksSettingsPanel";
const policy = resolveWebProviderProductPolicy();
const isProviderVisible = (providerId: string) =>
  canShowProviderInPrimaryUi(policy, providerId);
type HarnessConnectionSettingsClientWithInventory =
  NonNullable<HarnessConnectionSettingsProps["client"]> & Pick<AppServerClient, "listHarnessConnections" | "checkOpenCodeGoQuota">;

interface SettingsDialogProps {
  isOpen: boolean;
  runId?: string;
  workspaceId?: string | null;
  harnessClient?: HarnessConnectionSettingsClientWithInventory | null;
  harnessScope?: HarnessConnectionSettingsProps["scope"];
  harnessAccountId?: string | null;
  hookAudits?: readonly HookSettingsAuditReadModel[];
  initialSection?: SettingsSection;
  onUnarchiveSession?: (sessionId: string) => Promise<void>;
  onClose: () => void;
}
export function SettingsDialog({
  isOpen,
  runId,
  workspaceId = null,
  harnessClient = null,
  harnessScope = null,
  harnessAccountId = null,
  hookAudits = [],
  initialSection = "general",
  onUnarchiveSession = async () => undefined,
  onClose,
}: SettingsDialogProps) {
  const store = useProviderStore(runId, undefined, workspaceId);
  // Retain an in-flight setup's identity when General is hidden or closed.
  const [harnessContainer] = useState(() => document.createElement("div"));
  const harnessSlot = useRef<HTMLDivElement | null>(null);
  const [harnessAttached, setHarnessAttached] = useState(false);
  const harnessWorkspaceId = harnessScope?.workspaceId;
  const harnessEnvironmentId = harnessScope?.environmentId;
  const loadHarnessConnections = useMemo((): HarnessConnectionLoader | undefined => {
    const client = harnessClient;
    const list = client?.listHarnessConnections;
    if (!client || !list || !harnessAccountId || !harnessWorkspaceId || !harnessEnvironmentId) return undefined;
    return async (scope) => {
      if (scope.placement !== "cloud" || scope.workspaceId !== harnessWorkspaceId ||
          scope.environmentId !== harnessEnvironmentId) {
        throw new Error("Cloud connection inventory scope changed");
      }
      const result = await list.call(client, {
        workspaceId: scope.workspaceId,
        environmentId: scope.environmentId,
        harness: scope.harness,
      });
      if (result.workspaceId !== scope.workspaceId || result.environmentId !== scope.environmentId ||
          result.harness !== scope.harness) {
        throw new Error("Cloud connection inventory scope changed");
      }
      if (result.availability === "unavailable") {
        return {
          scope,
          availability: "unavailable",
          reason: result.reason ?? "Cloud connections are unavailable for this harness.",
        };
      }
      return {
        scope,
        connections: result.connections.filter((connection) => connection.status === "saved").map((connection) => ({
          connectionId: connection.connectionId,
          label: connection.label,
          provider: connection.providerId,
          authKind: connection.credentialKind,
        })),
      };
    };
  }, [harnessAccountId, harnessClient, harnessEnvironmentId, harnessWorkspaceId]);
  const mountHarnessSettings = useCallback((slot: HTMLDivElement | null) => {
    if (slot) slot.appendChild(harnessContainer);
    else if (harnessContainer.parentNode === harnessSlot.current) harnessContainer.remove();
    harnessSlot.current = slot;
    setHarnessAttached(Boolean(slot?.isConnected));
  }, [harnessContainer]);

  return (
    <>
      {createPortal(
        <HarnessConnectionSettings
          key={JSON.stringify([harnessAccountId, harnessScope?.workspaceId, harnessScope?.environmentId])}
          client={harnessClient}
          scope={harnessScope}
          placement="cloud"
          loadConnections={loadHarnessConnections}
          active={isOpen && harnessAttached && Boolean(harnessClient && harnessScope)}
        />,
        harnessContainer,
      )}
      <SharedSettingsDialog
        isOpen={isOpen}
        onClose={onClose}
        initialSection={initialSection}
        provider={providerSettingsAdapter(store)}
        isProviderVisible={isProviderVisible}
        generalContent={
          <>
            <div ref={mountHarnessSettings} />
            {harnessClient?.listHarnessConnections && harnessClient.checkOpenCodeGoQuota &&
              harnessAccountId && harnessScope ? (
                <OpenCodeGoAllowance
                  key={JSON.stringify([harnessAccountId, harnessScope.workspaceId, harnessScope.environmentId])}
                  client={harnessClient}
                  scope={harnessScope}
                />
              ) : null}
          </>
        }
        composerSettings={<ComposerSettingsSection />}
        archivedContent={
          <ArchivedChatsSettings
            isActive
            onUnarchiveSession={onUnarchiveSession}
          />
        }
        hooksContent={
          <HooksSettingsPanel
            isActive
            workspaceId={workspaceId}
            audits={hookAudits}
          />
        }
      />
    </>
  );
}
