import { mkdir, readdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { ClaudeDriver } from "@repo/harness-claude/server";
import type { CodexDriver } from "@repo/harness-codex/server";
import type { OpenCodeV2Driver } from "@repo/harness-opencode/server";
import { localClaude } from "./LocalAgentClaude.js";
import { localCodex } from "./LocalAgentCodex.js";
import { LocalAgentKey, type LocalAgentInput } from "./LocalAgentKey.js";
import { localOpenCode } from "./LocalAgentOpenCode.js";

type Environment = Readonly<Record<string, string>>;
type LocalDrivers = {
  codexExecutable?: string;
  codexOptions?: NonNullable<ConstructorParameters<typeof CodexDriver>[1]>;
  openCodeOptions?: ConstructorParameters<typeof OpenCodeV2Driver>[0];
  claudeOptions?: ConstructorParameters<typeof ClaudeDriver>[0];
  environment: (instanceDirectory: string) => Promise<{
    selectedEnvironment: Environment;
    inheritedEnvironment: Environment;
  }>;
};

function select(key: LocalAgentKey) {
  switch (key.scope.harness) {
    case "codex": return localCodex(key);
    case "opencode": return localOpenCode(key);
    case "claude": return localClaude(key);
    default: throw new Error("Unsupported local agent");
  }
}

/** Called once per attempt by the trusted Node bootstrap, before registration.
 * The host owns this fresh private directory and the separate delivery journal.
 */
export async function localAgentDrivers(input: LocalAgentInput): Promise<LocalDrivers> {
  const key = new LocalAgentKey(Object.freeze({ ...input }));
  const { selected, ...options } = await select(key);
  let prepared = false;
  return {
    ...options,
    environment: async directory => {
      if (prepared) throw new Error("Local environment already claimed");
      prepared = true;
      await key.current();
      if (!isAbsolute(directory) || await realpath(directory) !== directory)
        throw new Error("Invalid local instance path");
      const metadata = await stat(directory);
      if (!metadata.isDirectory() || metadata.uid !== process.getuid?.() ||
          (metadata.mode & 0o077) !== 0 || (await readdir(directory)).length !== 0)
        throw new Error("Expected a fresh private local instance directory");

      const home = join(directory, "home");
      const tmp = join(directory, "tmp");
      await mkdir(home, { mode: 0o700 });
      await mkdir(tmp, { mode: 0o700 });
      const inheritedEnvironment = Object.freeze({
        HOME: home, TMPDIR: tmp, TMP: tmp, TEMP: tmp,
        PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8",
      });
      const selectedEnvironment = Object.freeze(await selected(directory, inheritedEnvironment));
      await key.current();
      return { selectedEnvironment, inheritedEnvironment };
    },
  };
}
