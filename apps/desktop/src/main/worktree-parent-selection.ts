import { randomBytes } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import { basename, isAbsolute } from "node:path";
import { dialog, type BrowserWindow } from "electron";
import { LocalWorkspaceGrantSchema, WorkspaceIdSchema } from "@repo/platform-protocol";
import { z } from "zod";
import { WorkspaceSelectionTokens } from "./request-security";

const lifetimeMs = 5 * 60_000;
const sourceSchema = z.object({
  workspaceId: WorkspaceIdSchema,
  grantedAt: LocalWorkspaceGrantSchema.shape.grantedAt,
  baseCommitSha: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})(?![\s\S])/u)
    .refine((sha) => !/^0+$/u.test(sha)),
}).strict();
type Source = Readonly<z.infer<typeof sourceSchema>>;

export type DesktopWorktreeParentApproval = Readonly<{
  source: Source;
  parent: Readonly<{
    path: string;
    device: string;
    inode: string;
    birthtimeNs: string;
  }>;
  folderName: string;
  branchName: string;
}>;

/** Host-only selection receipt. The native writer must pin and verify this parent before effects. */
export class DesktopWorktreeParentSelection {
  private readonly approvals = new WorkspaceSelectionTokens<DesktopWorktreeParentApproval>();
  private readonly pending = new Map<number, symbol>();

  async choose(input: {
    window: BrowserWindow;
    senderId: number;
    source: Source;
    assertCurrent(): void;
  }): Promise<{ selectionToken: string; parentName: string; folderName: string; branchName: string } | null> {
    const { window, senderId } = input;
    const source = Object.freeze(sourceSchema.parse(input.source));
    input.assertCurrent();
    if (this.pending.has(senderId)) throw new Error("The worktree destination picker is already open");
    this.approvals.clearForSender(senderId);
    const original = Symbol();
    this.pending.set(senderId, original);
    const assertCurrent = () => {
      input.assertCurrent();
      if (this.pending.get(senderId) !== original || window.isDestroyed() || window.webContents.id !== senderId) {
        throw new Error("Worktree destination selection was interrupted");
      }
    };
    try {
      assertCurrent();
      const result = await dialog.showOpenDialog(window, {
        title: "Choose where to create the worktree",
        properties: ["openDirectory"],
      });
      assertCurrent();
      if (result.canceled || result.filePaths.length !== 1) return null;
      const path = await realpath(result.filePaths[0]!);
      assertCurrent();
      if (!isAbsolute(path) || !basename(path) || /[\0\r\n]/u.test(path)) {
        throw new Error("The selected parent folder is unavailable");
      }
      const selected = await lstat(path, { bigint: true });
      if (!selected.isDirectory() || selected.isSymbolicLink() || await realpath(path) !== path) {
        throw new Error("The selected parent folder changed");
      }
      const current = await lstat(path, { bigint: true });
      assertCurrent();
      if (!current.isDirectory() || current.dev !== selected.dev || current.ino !== selected.ino ||
          current.birthtimeNs !== selected.birthtimeNs) {
        throw new Error("The selected parent folder changed");
      }
      const id = randomBytes(16).toString("hex");
      const folderName = `legioncode-worktree-${id}`;
      const branchName = `legioncode/worktree-${id}`;
      const selectionToken = randomBytes(32).toString("base64url");
      this.approvals.issue(selectionToken, Object.freeze({
        source,
        parent: Object.freeze({
          path,
          device: selected.dev.toString(16),
          inode: selected.ino.toString(16),
          birthtimeNs: selected.birthtimeNs.toString(),
        }),
        folderName,
        branchName,
      }), senderId, Date.now() + lifetimeMs);
      return { selectionToken, parentName: basename(path), folderName, branchName };
    } finally {
      if (this.pending.get(senderId) === original) this.pending.delete(senderId);
    }
  }

  consume(token: string, senderId: number, currentSource: Source): DesktopWorktreeParentApproval | null {
    const approved = this.approvals.consume(token, senderId);
    if (!approved || approved.source.workspaceId !== currentSource.workspaceId ||
        approved.source.grantedAt !== currentSource.grantedAt ||
        approved.source.baseCommitSha !== currentSource.baseCommitSha) return null;
    return approved;
  }

  clearForSender(senderId: number): void {
    this.pending.delete(senderId);
    this.approvals.clearForSender(senderId);
  }

  clear(): void {
    this.pending.clear();
    this.approvals.clear();
  }
}
