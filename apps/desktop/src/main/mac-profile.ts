import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { accountProfileKey, macDesktopRoot, type LocalProfile } from "./account-profile";

export function owned(path: string, directory: boolean) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return false;
  if (info.uid !== process.getuid?.() || (info.mode & 0o077) || realpathSync(path) !== path ||
      (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1)) {
    throw new Error("Invalid Mac profile");
  }
  return true;
}

// Resolve only the standard Desktop profile for this target and account.
// Never accept a path or account identity from the renderer.
export function standardProfile(profile: LocalProfile) {
  const root = macDesktopRoot();
  if (!owned(root, true)) return;
  const key = accountProfileKey(profile.owner);
  const owner = join(root, "legacy-profile-owner");
  if (owned(owner, false) && readFileSync(owner, "utf8") === key) return root;
  const path = join(root, "account-profiles", key);
  return owned(path, true) ? path : undefined;
}
