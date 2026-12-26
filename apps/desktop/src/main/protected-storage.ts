import { safeStorage } from "electron";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { prepareDesktopPrivateDirectory } from "./desktop-private-profile";

import { fileStorage } from "./device-profile";
export { fileStorage };

// Local files protect against other OS users. A process running as the same
// user can read the key. Keep it outside the checkout and out of renderer IPC.
function fileKey(root: string, create: boolean) {
  const dir = join(root, "private-storage");
  prepareDesktopPrivateDirectory(dir);
  const path = join(dir, "storage-v1.key");
  if (create) {
    try {
      writeFileSync(path, randomBytes(32), { flag: "wx", mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.uid !== process.getuid?.() || info.nlink !== 1 ||
        (info.mode & 0o7777) !== 0o600 || info.size !== 32) throw new Error("Invalid local storage key");
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

function requireSystemStorage() {
  if (fileStorage || !safeStorage.isEncryptionAvailable() ||
      (process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text"))
    throw new Error("Protected storage is unavailable");
}

export function sealPrivate(root: string, purpose: string, value: string) {
  if (!fileStorage) {
    requireSystemStorage();
    return safeStorage.encryptString(value);
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", fileKey(root, true), iv);
  cipher.setAAD(Buffer.from(purpose));
  const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return Buffer.concat([Buffer.from([1]), iv, cipher.getAuthTag(), data]);
}

export function openPrivate(root: string, purpose: string, bytes: Buffer) {
  if (!fileStorage) {
    requireSystemStorage();
    return safeStorage.decryptString(bytes);
  }
  if (bytes[0] !== 1 || bytes.length < 29) throw new Error("Unsupported local record");
  const cipher = createDecipheriv("aes-256-gcm", fileKey(root, false), bytes.subarray(1, 13));
  cipher.setAAD(Buffer.from(purpose));
  cipher.setAuthTag(bytes.subarray(13, 29));
  return Buffer.concat([cipher.update(bytes.subarray(29)), cipher.final()]).toString("utf8");
}
