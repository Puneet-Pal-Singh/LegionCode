import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { localOpenCodeContinuation } from "./LocalOpenCodeContinuation.js";
import { publicZenConnection } from "./LocalAgentZen.js";
import type { LocalAgentKey, LocalCommand, LocalHost, LocalSettlement } from "./LocalAgentKey.js";

type Environment = Readonly<Record<string, string>>;

type Permissions = readonly { action: string; resource: string; effect: "allow" | "ask" | "deny" }[];

function openAIModel(modelId: string) {
  const id = modelId.replace(/^openai\//, "");
  if (!id || /[\s/#]/u.test(id)) throw new Error("Invalid selected OpenAI model");
  return { providerID: "openai", id, variant: "default" };
}

async function isolatedDirectories(directory: string) {
  const isolated = {
    XDG_CONFIG_HOME: join(directory, "config"),
    XDG_CACHE_HOME: join(directory, "cache"),
    XDG_STATE_HOME: join(directory, "state"),
    XDG_DATA_HOME: join(directory, "data"),
  };
  for (const path of Object.values(isolated)) await mkdir(path, { mode: 0o700 });
  return isolated;
}

export function localOpenCode(
  key: LocalAgentKey, serverEnvironment: (isolated: Environment) => Environment,
  reviewPermissions: (enabled: boolean) => Permissions,
) {
  let permissions: Permissions | undefined;
  const { scope } = key;
  const zen = scope.connectionId === publicZenConnection;
  const model = (id: string) => zen ? { providerID: "opencode", id, variant: "default" } : openAIModel(id);
  let sessionId: string | undefined;
  const openCodeOptions = {
    executable: key.executable(),
    continuation: localOpenCodeContinuation(key),
    protocolVersion: scope.protocolVersion,
    resolveConfiguration: async (command: LocalCommand) => {
      const selection = key.bind(command.selection);
      return { model: model(selection.modelId), priorThreadTokens: 0 };
    },
    resolvePolicy: async (command: LocalCommand, reviews: boolean) => {
      if (permissions) throw new Error("OpenCode policy already selected");
      permissions = reviewPermissions(reviews);
      return { selection: key.bind(command.selection), permissions };
    },
    acquireSelectedApiKey: zen
      ? async () => { throw new Error("Public Zen cannot acquire credentials"); }
      : key.acquireSelectedApiKey,
    assertEffectivePolicy: async (request: {
      command: LocalCommand;
      host: LocalHost;
      nativePid: number | null;
      externalSessionId: string | null;
      agent: string | undefined;
      model: unknown;
      permissions: unknown;
    }) => {
      const { command, host, nativePid, externalSessionId } = request;
      const selection = key.bind(command.selection, host.processGeneration);
      if (command.filesystemRoot !== host.workspaceRoot || request.agent !== undefined ||
          !isDeepStrictEqual(request.model, model(selection.modelId)) ||
          !permissions || !isDeepStrictEqual(request.permissions, permissions) ||
          (externalSessionId !== null && (!externalSessionId.trim() || nativePid === null)) ||
          (sessionId !== undefined && sessionId !== externalSessionId))
        throw new Error("OpenCode profile changed");
      await key.protect(host, nativePid);
      if (externalSessionId !== null) sessionId = externalSessionId;
    },
    proveQuiescence: async (request: LocalSettlement & { host: LocalHost }) => {
      if (request.host.processGeneration !== request.session.processGeneration ||
          (sessionId !== undefined && request.session.externalSessionId !== sessionId))
        throw new Error("OpenCode settlement scope changed");
      return key.proveQuiescence(request);
    },
  };
  return {
    openCodeOptions,
    selected: async (directory: string) => serverEnvironment(await isolatedDirectories(directory)),
  };
}
