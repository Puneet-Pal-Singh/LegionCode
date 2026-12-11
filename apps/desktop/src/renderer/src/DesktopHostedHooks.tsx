import { useMemo } from "react";
import { HooksSettingsView } from "@legioncode/client-ui";
import { HookDefinitionSchema, type HookDefinitionsClient } from "@legioncode/sdk";
import type { HostedRequestScope } from "../../shared/hosted-request";

export function DesktopHostedHooks({ accountId, generation, target, expectedWorkspaceId }: HostedRequestScope) {
  const client = useMemo<HookDefinitionsClient>(() => {
    const scope = { accountId, generation, target, expectedWorkspaceId };
    return {
      async list(workspaceId) {
        return HookDefinitionSchema.array().parse(await window.desktop.hostedHooks({
          operation: "list", workspaceId, scope,
        }));
      },
      async update(workspaceId, definition) {
        return HookDefinitionSchema.parse(await window.desktop.hostedHooks({
          operation: "update", workspaceId, scope, definition,
        }));
      },
      async delete(workspaceId, handlerId) {
        await window.desktop.hostedHooks({ operation: "delete", workspaceId, scope, handlerId });
      },
    };
  }, [accountId, generation, target, expectedWorkspaceId]);
  return <HooksSettingsView client={client} workspaceId={expectedWorkspaceId} />;
}
