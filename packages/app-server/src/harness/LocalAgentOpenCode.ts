import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  createOpenCodeServerPassword, openCodeServerEnvironment, OPENCODE_TRANSPORT, OPENCODE_VERSION,
  type OpenCodeV2Driver,
} from "@repo/harness-opencode/server";
import type { LocalAgentKey } from "./LocalAgentKey.js";

const permissions = [{ action: "*", resource: "*", effect: "deny" }] as const;

function openAIModel(modelId: string) {
  const id = modelId.replace(/^openai\//, "");
  if (!id || /[\s/#]/u.test(id)) throw new Error("Invalid selected OpenAI model");
  return { providerID: "openai", id, variant: "default" };
}

async function selected(directory: string) {
  const isolated = {
    XDG_CONFIG_HOME: join(directory, "config"),
    XDG_CACHE_HOME: join(directory, "cache"),
    XDG_STATE_HOME: join(directory, "state"),
    XDG_DATA_HOME: join(directory, "data"),
  };
  for (const path of Object.values(isolated)) await mkdir(path, { mode: 0o700 });
  return openCodeServerEnvironment(isolated, createOpenCodeServerPassword());
}

export function localOpenCode(key: LocalAgentKey) {
  const { scope } = key;
  if (scope.transport !== OPENCODE_TRANSPORT || scope.runtimeVersion !== OPENCODE_VERSION ||
      scope.protocolVersion !== OPENCODE_VERSION)
    throw new Error("Unsupported local OpenCode runtime");

  let sessionId: string | undefined;
  const openCodeOptions: ConstructorParameters<typeof OpenCodeV2Driver>[0] = {
    executable: key.executable(),
    protocolVersion: scope.protocolVersion,
    resolveConfiguration: async command => {
      const selection = key.bind(command.selection);
      // Only a fresh native session is supported by this driver.
      return { model: openAIModel(selection.modelId), priorThreadTokens: 0 };
    },
    resolvePolicy: async command => ({ selection: key.bind(command.selection), permissions }),
    acquireSelectedApiKey: async ({ command, processGeneration, signal }) => {
      key.bind(command.selection, processGeneration);
      return key.lease(signal);
    },
    assertEffectivePolicy: async request => {
      const { command, host, nativePid, externalSessionId } = request;
      const selection = key.bind(command.selection, host.processGeneration);
      if (command.filesystemRoot !== host.workspaceRoot || request.agent !== undefined ||
          !isDeepStrictEqual(request.model, openAIModel(selection.modelId)) ||
          !isDeepStrictEqual(request.permissions, permissions) ||
          (externalSessionId !== null && (!externalSessionId.trim() || nativePid === null)) ||
          (sessionId !== undefined && sessionId !== externalSessionId))
        throw new Error("OpenCode profile changed");
      await key.protect(host, nativePid);
      if (externalSessionId !== null) sessionId = externalSessionId;
    },
    proveQuiescence: async request => {
      if (request.host.processGeneration !== request.session.processGeneration ||
          (sessionId !== undefined && request.session.externalSessionId !== sessionId))
        throw new Error("OpenCode settlement scope changed");
      return key.proveQuiescence(request);
    },
  };
  return { openCodeOptions, selected };
}
