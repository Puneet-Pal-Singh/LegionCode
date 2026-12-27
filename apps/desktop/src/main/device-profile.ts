import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { z } from "zod";
import { agentCommands, agentNames, defaultPreferences, LocalProfilePreferences, type CatalogKind } from "../shared/local-provider-profile";

export function agentBinary(kind: CatalogKind, home: string, override: string) {
  if (override) return override;
  const dirs = [
    join(home, ".local/bin"), join(home, ".opencode/bin"), join(home, ".npm-global/bin"),
    join(home, ".bun/bin"), join(home, ".local/share/pnpm"), join(home, "Library/pnpm"),
    "/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin", "/usr/bin", "/bin",
    ...(process.env.PATH ?? "").split(delimiter).filter(isAbsolute),
  ];
  for (const dir of new Set(dirs)) {
    const path = join(dir, agentCommands[kind]);
    try {
      if (!statSync(path).isFile()) continue;
      accessSync(path, constants.X_OK);
      return path;
    } catch { continue; }
  }
  return undefined;
}

export const stored = z.object({
  grant: z.string().optional(),
  prefs: LocalProfilePreferences,
  variables: z.record(z.string(), z.string()),
  password: z.string(),
});

export const fileStorage = process.platform === "darwin";
export const profileFile = (root: string, kind: CatalogKind, legacy = false) =>
  join(root, `provider-profile-${kind}${fileStorage && !legacy ? "-v2" : ""}.json`);

export function readDeviceProfile(root: string, kind: CatalogKind): z.infer<typeof stored> {
  try {
    return stored.parse(JSON.parse(readFileSync(profileFile(root, kind), "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      throw new Error("Could not read provider settings.");
    if (fileStorage) {
      try {
        // Carry forward ordinary preferences only. Reconnect secrets explicitly.
        const { prefs } = stored.parse(JSON.parse(readFileSync(profileFile(root, kind, true), "utf8")));
        return { prefs, variables: {}, password: "" };
      } catch (legacyError) {
        if ((legacyError as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("Could not read provider settings.");
      }
    }
    return {
      prefs: {
        ...defaultPreferences,
        label: agentNames[kind],
      },
      variables: {},
      password: "",
    };
  }
}
