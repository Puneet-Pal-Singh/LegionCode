import { CodexDriver, codexApiKeyIdentityFingerprint, codexRuntime } from "@repo/harness-codex/server";
import type { LocalAgentKey } from "./LocalAgentKey.js";

export async function localCodex(key: LocalAgentKey) {
  const { scope, policy } = key;
  const codexExecutable = key.executable();
  if (scope.transport !== "codex_app_server_stdio" || scope.runtimeVersion !== codexRuntime.version ||
      scope.protocolVersion !== codexRuntime.schemaSha256)
    throw new Error("Unsupported local Codex runtime");

  const codexOptions: NonNullable<ConstructorParameters<typeof CodexDriver>[1]> = {
    modelProvider: "openai",
    policy,
    accountBinding: {
      instanceId: scope.instanceId,
      connectionId: scope.connectionId,
      authOwnerGeneration: scope.authOwnerGeneration,
      identityFingerprint: codexApiKeyIdentityFingerprint(await key.borrow()),
    },
    apiKeyCustody: {
      acquire: async ({ command, processGeneration, signal }) => {
        key.bind(command.selection, processGeneration);
        return key.lease(signal);
      },
      assertProtectedServer: async ({ command, host, nativePid, signal }) => {
        key.bind(command.selection, host.processGeneration);
        if (host.workspaceRoot !== command.filesystemRoot || host.environment.CODEX_HOME !== host.instanceDirectory)
          throw new Error("Codex launch boundary changed");
        await key.protect(host, nativePid, signal);
      },
    },
  };
  if (!CodexDriver.supportsBinding({ ...scope, billingSource: "api_key" }, codexExecutable, codexOptions))
    throw new Error("Invalid local Codex binding");
  return {
    codexExecutable, codexOptions,
    selected: async (directory: string) => ({ CODEX_HOME: directory }),
  };
}
