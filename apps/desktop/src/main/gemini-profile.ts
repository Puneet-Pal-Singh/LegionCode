import { join } from "node:path";
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { getDesktopProtectedProfilePath, prepareDesktopPrivateDirectory } from "./desktop-private-profile";

// Gemini mode requires a setting as well as the environment variable. Keep the
// user's regular Google login and CLI settings untouched across mode changes.
export function geminiProfile(userData: string) {
  const root = getDesktopProtectedProfilePath(userData);
  const home = join(root, "gemini-home");
  const dot = join(home, ".gemini");
  const dir = join(dot, "antigravity-cli");
  for (const path of [root, home, dot, dir]) prepareDesktopPrivateDirectory(path);
  const file = join(dir, "settings.json");
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info) writeFileSync(file, '{"modelProvider":"gemini"}\n', { flag: "wx", mode: 0o600 });
  else if (!info.isFile() || info.nlink !== 1 || info.size > 1048576 ||
    JSON.parse(readFileSync(file, "utf8"))?.modelProvider !== "gemini")
    throw new Error("Check the Gemini profile provider setting.");
  return home;
}
