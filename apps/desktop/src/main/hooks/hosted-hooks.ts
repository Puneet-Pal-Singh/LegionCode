import { z } from "zod";
import { createHookDefinitionsClient, HookDefinitionSchema, HookHandlerIdSchema } from "@legioncode/sdk";
import { WorkspaceScopeIdSchema } from "@repo/platform-protocol";
import { HostedRequestScopeSchema } from "../../shared/hosted-request";
import type { DesktopHostedAccount } from "../hosted-account";
import { DESKTOP_HOSTED_TARGET } from "../hosted-target";

const scope = { workspaceId: WorkspaceScopeIdSchema, scope: HostedRequestScopeSchema };
const command = z.discriminatedUnion("operation", [
  z.object({ ...scope, operation: z.literal("list") }).strict(),
  z.object({ ...scope, operation: z.literal("update"), definition: HookDefinitionSchema }).strict(),
  z.object({ ...scope, operation: z.literal("delete"), handlerId: HookHandlerIdSchema }).strict(),
]);

export async function manageHostedHooks(account: DesktopHostedAccount, value: unknown) {
  const request = command.parse(value);
  const { workspaceId } = request;
  if (workspaceId !== request.scope.expectedWorkspaceId) throw new Error("Hook workspace changed.");
  return account.run(request.scope, async session => {
    const client = createHookDefinitionsClient(DESKTOP_HOSTED_TARGET.brainOrigin, (url, init) =>
      session.fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(15000) }));
    switch (request.operation) {
      case "list": return client.list(workspaceId);
      case "update": return client.update(workspaceId, request.definition);
      case "delete": return client.delete(workspaceId, request.handlerId);
    }
  });
}
