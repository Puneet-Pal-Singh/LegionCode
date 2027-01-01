import { dialog, type BrowserWindow } from "electron";
import { DesktopProviderCredentialStore } from "./desktop-provider-credential-store";
import type { LocalProfile } from "./account-profile";

export async function openProviderStore(parent: BrowserWindow, profile: LocalProfile, signedIn: boolean) {
  const store = new DesktopProviderCredentialStore(profile.directory);
  if (process.platform !== "darwin" || !signedIn) return store;
  try {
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
