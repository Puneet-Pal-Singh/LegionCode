import { lstat, realpath } from "node:fs/promises";
import { join } from "node:path";

const root = "/Library/Application Support/LegionCode";
const application = join(root, "Applications", "LegionCode Desktop.app");
const state = join(root, "NativeExecution");
const broker = "/Library/PrivilegedHelperTools/dev.legioncode.desktop.native-host";
export const INSTALLED_INSTALLER = broker + "-installer";

type Installation = "absent" | "standalone" | "incomplete" | "otherApp" | "staged" | "configured";

async function present(path: string, mode?: number): Promise<boolean> {
  try {
    const entry = await lstat(path);
    if (mode !== undefined && (!entry.isFile() || entry.uid !== 0 || (entry.mode & 0o7777) !== mode))
      throw new Error("Native setup file cannot be verified");
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
    throw error;
  }
}

/** Read-only preflight. Never read a permit or start the launchd service before
 * its root-only approval exists. Only the C owner can authorize or qualify it. */
export async function nativeHostInstallation(bundlePath: string | undefined): Promise<Installation> {
  try {
    const [installed, helper, installer, launch, staged] = await Promise.all([
      present(application), present(broker, 0o555), present(INSTALLED_INSTALLER, 0o555),
      present("/Library/LaunchDaemons/dev.legioncode.desktop.native-host.plist", 0o644),
      present(join(state, "install.staged"), 0o600),
    ]);
    if (!installed && !helper && !installer && !launch && !staged &&
        !await present(state) && !await present("/private/var/legioncode-native-work"))
      return await present("/Applications/LegionCode Desktop.app") ? "standalone" : "absent";
    if (!installed || !helper || !installer || !launch || !staged ||
        await realpath(application) !== application || await present(join(state, "configure.pending")) ||
        await present(join(state, "approval.next")))
      return "incomplete";
    const configured = await present(join(state, "approval.plist"), 0o600);
    if (configured !== await present(join(state, "configure.staged"), 0o600)) return "incomplete";
    if (bundlePath !== application) return "otherApp";
    return configured ? "configured" : "staged";
  } catch {
    return "incomplete";
  }
}

export function nativeSetupGuidance(installation: Installation, packaged: boolean): string | undefined {
  switch (installation) {
    case "absent":
      return "Install the Native setup PKG on a clean Mac, then open LegionCode Desktop from Applications and choose File → Set Up Local Execution…"
        + (packaged ? " The DMG and ZIP omit the system service."
          : " To build an unsigned development PKG from the repository, run corepack pnpm --filter @legioncode/desktop package:native-setup.");
    case "standalone":
      return "The Native setup PKG needs a free LegionCode Desktop name in Applications. A standalone copy already occupies it. Preserve that copy and use a clean installation for Native setup.";
    case "incomplete":
      return "The Native installation is incomplete or could not be verified. Preserve the current installation and contact support before retrying.";
    case "otherApp":
      return "Quit this copy and launch the installed LegionCode Desktop from Applications. Only that copy can set up the local execution service.";
    case "staged":
    case "configured":
      return undefined;
  }
}
