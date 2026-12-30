import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { attemptDirectory } from "./LocalCodexContinuation.js";
import type { LocalAgentKey, LocalCommand, LocalSettlement } from "./LocalAgentKey.js";

type Binding = {
  readonly instanceDirectory: string;
  readonly session: LocalSettlement["session"];
  readonly selection: LocalCommand["selection"];
};
const maxBytes = 4 * 1024 * 1024;

async function checkpoint(key: LocalAgentKey, binding: Binding, saving: boolean) {
  const { instanceDirectory, selection, session } = binding;
  key.bind(selection);
  await key.current();
  const storage = dirname(dirname(instanceDirectory));
  if (
    instanceDirectory !== join(attemptDirectory(storage, selection.runAttemptId), "profile") ||
    saving !== (session.runAttemptId === selection.runAttemptId) ||
    session.instanceId !== selection.instanceId
  ) throw new Error("Invalid OpenCode attempt binding");

  const directory = attemptDirectory(storage, session.runAttemptId);
  const info = await lstat(directory);
  if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) ||
      await realpath(directory) !== directory) throw new Error("Invalid OpenCode attempt directory");

  // The provider only sees its empty profile. Bind this host-only sibling to
  // the retired process, conversation, selected account, grant and policy.
  const digest = createHash("sha256").update(JSON.stringify([
    session.runAttemptId, session.processGeneration, session.externalSessionId,
    selection.threadId, selection.userId, selection.workspaceId, selection.workspaceGrantId,
    selection.environmentId, selection.instanceId, selection.connectionId, selection.authOwnerGeneration,
    selection.billingSource, selection.modelId, selection.policyId, selection.policyRevision,
    selection.runtimeVersion, selection.protocolVersion,
  ])).digest("hex");
  return join(directory, "opencode-" + digest + ".json");
}

export function localOpenCodeContinuation(key: LocalAgentKey) {
  return {
    async load(binding: Binding) {
      const path = await checkpoint(key, binding, false);
      const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const info = await file.stat();
        if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid?.() ||
            (info.mode & 0o077) || info.size < 1 || info.size > maxBytes)
          throw new Error("Invalid retired OpenCode transcript");
        const bytes = await file.readFile();
        if (bytes.length !== info.size) throw new Error("OpenCode transcript changed");
        return JSON.parse(bytes.toString("utf8")) as unknown;
      } catch {
        throw new Error("Cannot load the retired OpenCode transcript");
      } finally {
        await file.close();
      }
    },
    async save(binding: Binding, transcript: unknown) {
      const path = await checkpoint(key, binding, true);
      const bytes = Buffer.from(JSON.stringify(transcript));
      if (bytes.length > maxBytes) throw new Error("OpenCode transcript exceeds the transfer limit");
      const file = await open(path, "wx", 0o600);
      try {
        await file.writeFile(bytes);
        await file.sync();
      } finally {
        await file.close();
      }
    },
  };
}
