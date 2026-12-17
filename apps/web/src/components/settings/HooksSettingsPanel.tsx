import { useMemo } from "react";
import { HooksSettingsView } from "@legioncode/client-ui";
import { createHookDefinitionsClient, type HookSettingsAuditReadModel } from "@legioncode/sdk";
import { getBrainHttpBase } from "../../lib/platform-endpoints.js";

export function HooksSettingsPanel({ isActive, workspaceId, audits }: {
  isActive: boolean;
  workspaceId?: string | null;
  audits?: readonly HookSettingsAuditReadModel[];
}) {
  const client = useMemo(() => createHookDefinitionsClient(getBrainHttpBase()), []);
  return isActive ? <HooksSettingsView client={client} workspaceId={workspaceId} audits={audits} /> : null;
}
