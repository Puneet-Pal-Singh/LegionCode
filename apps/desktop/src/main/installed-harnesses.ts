import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { delimiter, isAbsolute, join, normalize } from "node:path";
import {
  InstalledDesktopHarnessSchema,
  type InstalledDesktopHarness,
} from "../shared/desktop-api";

/** Discovery reports presence. The runtime and account owners still verify eligibility. */
export async function listInstalledHarnesses(home: string, overrides: Partial<Record<InstalledDesktopHarness, string | undefined>> = {}): Promise<InstalledDesktopHarness[]> {
  const windows = process.platform === "win32";
  const standardDirectories = windows
    ? [
        join(home, ".local", "bin"),
        join(home, ".bun", "bin"),
        join(process.env.APPDATA ?? join(home, "AppData", "Roaming"), "npm"),
      ]
    : [
        join(home, ".local", "bin"),
        join(home, ".npm-global", "bin"),
        join(home, ".opencode", "bin"),
        join(home, ".bun", "bin"),
        join(home, ".local", "share", "pnpm"),
        join(home, "Library", "pnpm"),
        "/opt/homebrew/bin",
        "/opt/local/bin",
        "/usr/local/bin",
        "/usr/bin",
        "/bin",
      ];

  const directories = [...new Set([
    ...(process.env.PATH ?? "").split(delimiter),
    ...standardDirectories,
  ].filter(isAbsolute).map(normalize))];
  const suffixes = windows ? [".exe", ".cmd", ".bat"] : [""];
  const harnesses = InstalledDesktopHarnessSchema.options;
  const installed = await Promise.all(harnesses.map(async (harness) => {
    const binary = overrides[harness];
    if (binary) return isAbsolute(binary) && isExecutable(binary);
    for (const directory of directories) {
      for (const suffix of suffixes) {
        if (await isExecutable(join(directory, (harness === "antigravity" ? "agy" : harness) + suffix))) return true;
      }
    }
    return false;
  }));

  return harnesses.filter((_, index) => installed[index]);
}

async function isExecutable(path: string): Promise<boolean> {
  try {
    if (!(await stat(path)).isFile()) return false;
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
