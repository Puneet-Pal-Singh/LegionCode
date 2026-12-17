import { APP_SERVER_PROTOCOL_VERSION, AppServerResponseSchema } from "@legioncode/app-server/protocol";
import { matchesTool, observerTool } from "@legioncode/sdk";
import { dialog, type BrowserWindow } from "electron";
import type { LocalHooksCommand } from "../../shared/local-hooks";
import type { LocalAppServerSupervisor } from "../local-app-server-supervisor";
import { inspectHookExecutable } from "./hook-executable";

export async function chooseHookCommand(
  command: Extract<LocalHooksCommand, { operation: "choose-command" }>,
  parent: BrowserWindow,
  server: Pick<LocalAppServerSupervisor, "request" | "localHooks">,
  assertCurrent: () => void,
  withCurrentWorkspace: <T>(operation: () => Promise<T>) => Promise<T>,
) {
  const { definition } = command;
  const filter = observerTool(definition);
  if (definition.source !== "user" || !definition.handlerId.startsWith("user.") || filter === null)
    throw new Error("Choose a supported hook event and filter.");

  async function currentProject() {
    assertCurrent();
    const response = AppServerResponseSchema.parse(await server.request({
      protocolVersion: APP_SERVER_PROTOCOL_VERSION, method: "workspace/current", params: {},
    }));
    assertCurrent();
    const grant = response.ok && response.method === "workspace/current" ? response.result.grant : null;
    if (!grant || grant.workspaceId !== command.workspaceId || grant.grantedAt !== command.grantedAt ||
        grant.readiness !== "ready" || !grant.capabilities.includes("git"))
      throw new Error("Open the selected Git project and try again.");
    return grant.displayName.replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu, " ");
  }

  const project = await currentProject();
  const selection = await dialog.showOpenDialog(parent, {
    title: "Choose a hook executable outside your project", properties: ["openFile"],
    buttonLabel: "Review command",
  });
  assertCurrent();
  const path = selection.filePaths[0];
  if (selection.canceled || !path || selection.filePaths.length !== 1)
    throw new Error("Command selection cancelled.");

  const pin = await inspectHookExecutable(path);
  assertCurrent();
  const scope = command.scope === "user" ? "All local Git projects on this profile" : "Only " + project;
  const trigger = matchesTool(definition.eventName) ? " · " + (filter || "all tools") : "";
  const confirmation = await dialog.showMessageBox(parent, {
    type: "warning", buttons: ["Cancel", "Trust command"], defaultId: 0, cancelId: 0,
    message: "Allow this executable to run as your user during Build turns?",
    detail: [
      pin.path, "", scope, definition.eventName + trigger,
      `Timeout of ${definition.timeoutMs / 1000} seconds · ${definition.enabled ? "Enabled" : "Disabled"}`,
      "", "The program receives event metadata and the project path as JSON on standard input. " +
        "LegionCode excludes prompt text and output. The program has your account’s file and network access.",
    ].join("\n"),
  });
  assertCurrent();
  if (confirmation.response !== 1) throw new Error("Command selection cancelled.");
  return withCurrentWorkspace(async () => {
    await currentProject();
    return server.localHooks({ ...command, operation: "install-command", pin });
  });
}
