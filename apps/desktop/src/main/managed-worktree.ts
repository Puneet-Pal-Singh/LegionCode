import { dialog, type BrowserWindow } from "electron";
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { basename, join } from "node:path";
import type { WorkspacePickRequest } from "../shared/desktop-api";
import type { LocalAppServerSupervisor } from "./local-app-server-supervisor";
import { managedRoot } from "./desktop-storage";
import { digest, privateFolder, storageHome } from "./storage-home";

export async function createDesktopWorktree(window: BrowserWindow, owner: string,
  request: Extract<WorkspacePickRequest, { mode: "managed-worktree" }>, server: LocalAppServerSupervisor, check: () => void) {
  check();
  const { workspaceId, grantedAt } = request;
  const source = await server.resolveWorkspaceFile({ workspaceId, path: "." });
  const root = await managedRoot(await storageHome(owner));
  const project = basename(source).replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 48);
  const directory = join(root, project + "-" + digest(workspaceId).slice(0, 12));
  const operationId = randomBytes(16).toString("hex");
  const target = join(directory, (request.purpose === "delegate" ? "legioncode-delegate-" : "legioncode-worktree-") + operationId);
  check();
  const checkout = request.purpose === "delegate"
    ? "The source must be clean. The subagent will use a new local branch legioncode/worktree-" + operationId + ". Review the task and send it in the new chat."
    : "The new checkout starts with detached HEAD.";
  const answer = await dialog.showMessageBox(window, {
    message: "Create a worktree for " + basename(source) + "?",
    detail: "Start from the current commit in " + source + ". Uncommitted edits stay in the original folder. " + checkout + "\n\n" + target,
    buttons: ["Create and open", "Cancel"], defaultId: 0, cancelId: 1,
  });
  if (answer.response !== 0) return null;
  check();
  const parent = await privateFolder(root, basename(directory));
  const pin = await open(parent, constants.O_DIRECTORY | constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await pin.stat({ bigint: true });
    check();
    const result = await server.worktreeSource({ type: "worktree-source", mode: "create", workspaceId, grantedAt,
      purpose: request.purpose, operationId, parent, device: String(info.dev), inode: String(info.ino) }, AbortSignal.timeout(60000));
    check();
    const current = await lstat(parent, { bigint: true });
    if (result.status !== "created" || current.dev !== info.dev || current.ino !== info.ino ||
        await realpath(target) !== target || !(await lstat(target)).isDirectory())
      throw new Error("The managed worktree was not confirmed");
    return target;
  } finally { await pin.close(); }
}
