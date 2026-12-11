import { useMemo } from "react";
import { HooksSettingsView } from "@legioncode/client-ui";
import type { HookSettingsAuditReadModel } from "@legioncode/sdk";
import { createHookDefinitionsClient } from "../../services/api/hookDefinitionsClient.js";

export function HooksSettingsPanel({ isActive, workspaceId, audits }: {
  isActive: boolean;
  workspaceId?: string | null;
  audits?: readonly HookSettingsAuditReadModel[];
}) {
  const client = useMemo(() => createHookDefinitionsClient(), []);
  return isActive ? <HooksSettingsView client={client} workspaceId={workspaceId} audits={audits} /> : null;
}
