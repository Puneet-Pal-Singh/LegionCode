import { dialog, type BrowserWindow } from "electron";
import { DesktopProviderCredentialStore } from "./desktop-provider-credential-store";
import { lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getDesktopProtectedProfilePath } from "./desktop-private-profile";
import { accountProfileKey, macDesktopRoot, type LocalProfile } from "./account-profile";

function owned(path: string, directory: boolean) {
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
function standardProfile(profile: LocalProfile) {
  const root = macDesktopRoot();
  if (!owned(root, true)) return;
  const key = accountProfileKey(profile.owner);
  const owner = join(root, "legacy-profile-owner");
  if (owned(owner, false) && readFileSync(owner, "utf8") === key) return root;
  const path = join(root, "account-profiles", key);
  return owned(path, true) ? path : undefined;
}

async function chooseStore(
  parent: BrowserWindow, profile: LocalProfile, local: DesktopProviderCredentialStore, signedIn: boolean,
) {
  const root = standardProfile(profile);
  if (!root || root === profile.directory) return local;
  const sharedDirectory = getDesktopProtectedProfilePath(root);
  if (!owned(sharedDirectory, true)) return local;
  const choice = join(profile.directory, "mac-provider-source");
  const key = accountProfileKey(profile.owner);
  if (owned(choice, false)) {
    return readFileSync(choice, "utf8") === key ? new DesktopProviderCredentialStore(root) : local;
  }
  // An unexpired offline session can resume a previous choice, never make a new one.
  if (!signedIn) return local;
  // A separate build with its own keys must never silently switch accounts or providers.
  if (owned(join(getDesktopProtectedProfilePath(profile.directory), "credentials.sqlite"), false) ||
      (await local.listConnectedProviders()).length) return local;
  const { response } = await dialog.showMessageBox(parent, {
    type: "question",
    message: "Use saved provider keys on this Mac?",
    detail: "Share provider connections with other LegionCode builds using this account and environment. Adding, replacing or removing a key affects those builds. Chats and projects stay separate.",
    buttons: ["Use saved keys", "Keep separate", "Later"],
    defaultId: 2, cancelId: 2,
  });
  if (response === 2) return local;
  writeFileSync(choice, response === 0 ? key : "local", { flag: "wx", mode: 0o600 });
  return response === 0 ? new DesktopProviderCredentialStore(root) : local;
}

export async function openProviderStore(parent: BrowserWindow, profile: LocalProfile, signedIn: boolean) {
  let store = new DesktopProviderCredentialStore(profile.directory);
  if (process.platform !== "darwin") return store;
  try {
    store = await chooseStore(parent, profile, store, signedIn);
    if (!signedIn) return store;
    await store.restorePreviousMacKeys(async () => {
      const { response } = await dialog.showMessageBox(parent, {
        type: "question",
        message: "Restore saved provider keys on this Mac?",
        detail: "An earlier LegionCode build saved keys for this account. Restore missing keys to encrypted local storage. Existing connections stay unchanged. macOS may ask for Keychain access.",
        buttons: ["Restore keys", "Later", "Keep disconnected"],
        defaultId: 1, cancelId: 1,
      });
      return response === 0 ? "restore" : response === 2 ? "skip" : "later";
    });
  } catch {
    // Never expose SQLite, validation or Keychain diagnostics to the renderer.
    if (!parent.isDestroyed()) await dialog.showMessageBox(parent, {
      type: "warning",
      message: "Couldn’t restore earlier provider keys",
      detail: "Your existing connections are unchanged. Reopen LegionCode to retry or connect a provider in Settings.",
    });
  }
  return store;
}
