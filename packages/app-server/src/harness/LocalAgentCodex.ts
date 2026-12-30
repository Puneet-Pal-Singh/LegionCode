import type { LocalAgentKey, LocalCommand, LocalHost } from "./LocalAgentKey.js";

export async function localCodex(key: LocalAgentKey, identityFingerprint: (apiKey: string) => string) {
  const { scope, policy } = key;
  const codexExecutable = key.executable();
  const codexOptions = {
    modelProvider: "openai",
    policy,
    accountBinding: {
      instanceId: scope.instanceId,
      connectionId: scope.connectionId,
      authOwnerGeneration: scope.authOwnerGeneration,
      identityFingerprint: identityFingerprint(await key.borrow()),
    },
    apiKeyCustody: {
      acquire: key.acquireSelectedApiKey,
      assertProtectedServer: async ({ command, host, nativePid, signal }: {
        command: LocalCommand;
        host: LocalHost & { environment: Readonly<Record<string, string>>; instanceDirectory: string };
        nativePid: number;
        signal: AbortSignal;
      }) => {
        key.bind(command.selection, host.processGeneration);
        if (host.workspaceRoot !== command.filesystemRoot || host.environment.CODEX_HOME !== host.instanceDirectory)
          throw new Error("Codex launch boundary changed");
        await key.protect(host, nativePid, signal);
      },
    },
  };
  return {
    codexExecutable, codexOptions,
    selected: async (directory: string) => ({ CODEX_HOME: directory }),
  };
}
