import { dialog, type BrowserWindow } from "electron";
import type { LocalAppServerSupervisor } from "./local-app-server-supervisor";
import type { LocalProfile } from "./account-profile";
import { standardProfile } from "./mac-profile";

/** Only the native chooser sees the saved paths. A renderer repository name
 * cannot authorize a folder or supply a path to the grant service. */
export async function pickSavedProject(
  parent: BrowserWindow, profile: LocalProfile, repository: string,
  server: LocalAppServerSupervisor, assertCurrent: () => void,
): Promise<string | null> {
  let paths: string[] = [];
  if (process.platform === "darwin") {
    try {
      const root = standardProfile(profile);
      if (root && root !== profile.directory) paths = await server.savedProjectFolders(root, repository);
    } catch {
      assertCurrent();
      const { response } = await dialog.showMessageBox(parent, {
        message: "Saved projects are unavailable",
        detail: "Close the other LegionCode build and try again, or open the folder directly.",
        buttons: ["Open folder…", "Cancel"], defaultId: 1, cancelId: 1,
      });
      if (response !== 0) return null;
    }
  }
  assertCurrent();
  if (paths.length) {
    const { response } = await dialog.showMessageBox(parent, {
      message: `Open ${repository} on this Mac?`,
      detail: paths.map((path, index) => `${index + 1}. ${path}`).join("\n\n"),
      buttons: [...paths.map((_, index) => paths.length === 1 ? "Open project" : `Open ${index + 1}`),
        "Other folder…", "Cancel"],
      defaultId: paths.length === 1 ? 0 : paths.length + 1, cancelId: paths.length + 1,
    });
    assertCurrent();
    if (response !== paths.length) return paths[response] ?? null;
  }
  const result = await dialog.showOpenDialog(parent, {
    properties: ["openDirectory"], title: `Open local checkout of ${repository}`, buttonLabel: "Open project",
  });
  return result.canceled ? null : result.filePaths[0] ?? null;
}
