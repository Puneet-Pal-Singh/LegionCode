import { lstat, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isLegacyGitMismatch, type LocalFilesystemWorkspaceIdentity, type StoredLocalWorkspaceGrant } from "@repo/event-store/local";
import { parseNativeGitMetadataIdentity } from "@legioncode/execution-engine/runtime/desktop/NativeFilesystemBridge";

type Grant = Extract<StoredLocalWorkspaceGrant, { version: 2 | 3 }>;

// Only the trusted App Server profile can anchor the mount. Both the original
// grant and the fresh pin must be on that same volume.
export async function readProfileAnchor(directory: string): Promise<LocalFilesystemWorkspaceIdentity | undefined> {
  if (process.platform !== "darwin") return;
  const root = await lstat(directory, { bigint: true });
  if (!root.isDirectory() || root.ino <= 0n || root.birthtimeNs <= 0n) return;
  return { device: root.dev.toString(16), inode: root.ino.toString(16), birthtimeNs: root.birthtimeNs.toString(16) };
}

export function onProfileVolume(grant: Grant, device: string): boolean {
  if (grant.version === 3) return grant.filesystemIdentity.device === device;
  const parts = parseNativeGitMetadataIdentity(grant.gitMetadataIdentity).split(":");
  for (let i = 1; i < parts.length; i += 4) {
    if (parts[i] !== device || parts[i + 1] === "0" || parts[i + 2] === "0") return false;
  }
  return true;
}

// This only derives the expected identity. The caller must still compare the
// entire receipt against the held directory before committing the new device.
export async function remountCandidate(grant: Grant, profile: LocalFilesystemWorkspaceIdentity): Promise<Grant | undefined> {
  const previous = grant.profileAnchor;
  if (previous) {
    if (grant.grant.readiness !== "ready" || previous.device === profile.device ||
        previous.inode !== profile.inode || previous.birthtimeNs !== profile.birthtimeNs ||
        !onProfileVolume(grant, previous.device)) return;
  } else {
    // Before profile anchors, only Git receipts carry independent birth and
    // inode evidence for both the root and Git metadata. Restrict migration to
    // the user's home on the system data volume, never a removable volume.
    if (process.platform !== "darwin" || grant.version !== 2 ||
        (grant.grant.readiness !== "ready" && !isLegacyGitMismatch(grant))) return;
    const device = parseNativeGitMetadataIdentity(grant.gitMetadataIdentity).split(":")[1];
    if (!device || device === "0" || !onProfileVolume(grant, device) ||
        (device === profile.device && grant.grant.readiness !== "ready")) return;
    const home = await realpath(homedir());
    if (!grant.path.startsWith(home + "/")) return;
    const data = await lstat("/System/Volumes/Data", { bigint: true });
    if (!data.isDirectory() || data.dev.toString(16) !== profile.device) return;
  }
  if (grant.version === 3) return { ...grant, profileAnchor: profile,
    filesystemIdentity: { ...grant.filesystemIdentity, device: profile.device } };
  const parts = grant.gitMetadataIdentity.split(":");
  for (let i = 1; i < parts.length; i += 4) parts[i] = profile.device;
  return { ...grant, profileAnchor: profile, gitMetadataIdentity: parts.join(":") };
}
