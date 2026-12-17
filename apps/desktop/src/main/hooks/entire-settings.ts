import type { LocalAppServerProcessControl } from "@legioncode/app-server/local-process";
import { lstat } from "node:fs/promises";
import type { EntireCommand, EntireStatus } from "../../shared/entire-connector";
import { activeConnection, connection, connectorInstalled, disconnect, installConnector } from "./entire-agent-legioncode.mjs";
import source from "./entire-agent-legioncode.mjs?raw";

export async function manageEntire(
  request: EntireCommand, bind: LocalAppServerProcessControl["bindWorkspaceFiles"],
): Promise<EntireStatus> {
  if (!bind || process.platform !== "darwin") return "unavailable";
  const binding = await bind(request.workspaceId);
  try {
    const root = binding.filesystemRoot;
    const [held, named] = await Promise.all([binding.rootDirectory.stat(), lstat(root)]);
    binding.assertCurrent();
    if (request.grantedAt !== binding.workspace.grantedAt || binding.workspace.workspaceId !== request.workspaceId ||
        !named.isDirectory() || held.dev !== named.dev || held.ino !== named.ino) return "unavailable";
    if (request.operation === "install") await installConnector(source);
    if (request.operation === "disconnect") await disconnect(root);
    binding.assertCurrent();
    if (!await connectorInstalled()) return "missing";
    try {
      if (await activeConnection(root)) return "connected";
      return await connection(root) ? "inactive" : "installed";
    } catch { return "changed"; }
  } finally {
    await binding.close();
  }
}
