import { chmodSync, lstatSync, mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { DESKTOP_PROVIDER_CREDENTIAL_DIRECTORY } from "../shared/desktop-api";

export function getDesktopProtectedProfilePath(userData: string): string {
  return join(realpathSync(userData), DESKTOP_PROVIDER_CREDENTIAL_DIRECTORY);
}

export function prepareDesktopPrivateDirectory(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const directory = lstatSync(path);
  const uid = process.getuid?.();
  if (!directory.isDirectory() || (uid !== undefined && directory.uid !== uid)) {
    throw new Error("The protected Desktop profile directory is unavailable");
  }
  // On Windows the Electron profile supplies the inherited ACL.
  if (uid !== undefined && (directory.mode & 0o7777) !== 0o700) chmodSync(path, 0o700);
}
