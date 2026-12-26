import { randomBytes } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import { basename, isAbsolute } from "node:path";
import { dialog, type BrowserWindow } from "electron";
import type { MacHostBrokerClient } from "@legioncode/execution-engine/runtime/desktop/MacHostBrokerClient";
import { MacHostBrokerError } from "@legioncode/execution-engine/runtime/desktop/MacHostBrokerProtocol";
import { LocalWorkspaceGrantSchema, WorkspaceIdSchema } from "@repo/platform-protocol";
import { z } from "zod";
import { WorkspaceSelectionTokens } from "./request-security";
import type { LocalAppServerSupervisor } from "./local-app-server-supervisor";

const lifetimeMs = 5 * 60_000;
type WorktreeSupervisor = Pick<LocalAppServerSupervisor, "worktreeSource" | "worktreeSourceGeneration">;
const directoryIdentity = z.object({
  device: z.string().regex(/^(0|[1-9][0-9]{0,19})$/u),
  inode: z.string().regex(/^[1-9][0-9]{0,19}$/u),
  birthtimeNs: z.string().regex(/^(0|[1-9][0-9]{0,19})$/u),
}).strict();
const sourceSchema = z.object({
  workspaceId: WorkspaceIdSchema,
  grantedAt: LocalWorkspaceGrantSchema.shape.grantedAt,
  repositoryIdentity: LocalWorkspaceGrantSchema.shape.repositoryIdentity.unwrap(),
  root: directoryIdentity,
  grantGeneration: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  brokerGeneration: z.string().regex(/^[a-f0-9]{64}$/u),
  baseCommitSha: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})(?![\s\S])/u)
    .refine((sha) => !/^0+$/u.test(sha)),
}).strict();
type Source = Readonly<Omit<z.infer<typeof sourceSchema>, "root"> & {
  root: Readonly<z.infer<typeof directoryIdentity>>;
}>;

export type DesktopWorktreeParentApproval = Readonly<{
  source: Source;
  operationId: string;
  actorUid: number;
  utilityGeneration: number;
  parent: Readonly<{
    path: string;
    device: string;
    inode: string;
    birthtimeNs: string;
  }>;
  folderName: string;
  branchName: string;
}>;

type HeldApproval = Readonly<{ approval: DesktopWorktreeParentApproval; parentDirectory: FileHandle }>;
type ActiveParentLoan = HeldApproval & Readonly<{ assertCurrent(): void }>;

function sameDirectory(left: BigIntStats, right: BigIntStats, actorUid: number): boolean {
  return left.isDirectory() && right.isDirectory() && left.uid === BigInt(actorUid) &&
    right.uid === left.uid && left.dev === right.dev && left.ino === right.ino &&
    left.birthtimeNs === right.birthtimeNs;
}

function sameSource(left: Source, right: Source): boolean {
  return left.workspaceId === right.workspaceId && left.grantedAt === right.grantedAt &&
    left.repositoryIdentity === right.repositoryIdentity && left.grantGeneration === right.grantGeneration &&
    left.brokerGeneration === right.brokerGeneration && left.baseCommitSha === right.baseCommitSha &&
    left.root.device === right.root.device && left.root.inode === right.root.inode &&
    left.root.birthtimeNs === right.root.birthtimeNs;
}

/** Main owns the original directory from the chooser until its one private loan settles. */
export class DesktopWorktreeParentSelection {
  private readonly closing = new Set<FileHandle>();
  private readonly approvals = new WorkspaceSelectionTokens<HeldApproval>(({ parentDirectory }) => {
    void this.close(parentDirectory).catch(() => undefined);
  });
  private readonly pending = new Map<number, { cancelled: boolean }>();

  private async close(directory: FileHandle): Promise<void> {
    this.closing.add(directory);
    await directory.close();
    this.closing.delete(directory);
  }

  async choose(input: {
    window: BrowserWindow;
    senderId: number;
    workspaceId: Source["workspaceId"];
    grantedAt: Source["grantedAt"];
    baseCommitSha: Source["baseCommitSha"];
    supervisor: WorktreeSupervisor;
    signal: AbortSignal;
    assertCurrent(): void;
  }): Promise<{ selectionToken: string; parentName: string; folderName: string; branchName: string } | null> {
    const { window, senderId } = input;
    const actorUid = process.geteuid?.();
    const utilityGeneration = input.supervisor.worktreeSourceGeneration();
    if (actorUid === undefined || actorUid < 501 || this.closing.size || utilityGeneration === null)
      throw new Error("Managed worktree destination custody is unavailable");
    input.assertCurrent();
    if (this.pending.has(senderId)) throw new Error("The worktree destination picker is already open");
    this.approvals.clearForSender(senderId);
    const original = { cancelled: false };
    this.pending.set(senderId, original);
    const assertCurrent = () => {
      input.signal.throwIfAborted();
      input.assertCurrent();
      if (original.cancelled || this.pending.get(senderId) !== original || window.isDestroyed() || window.webContents.id !== senderId ||
          input.supervisor.worktreeSourceGeneration() !== utilityGeneration) {
        throw new Error("Worktree destination selection was interrupted");
      }
    };
    let directory: FileHandle | undefined;
    try {
      assertCurrent();
      const current = await input.supervisor.worktreeSource({
        type: "worktree-source", mode: "describe", workspaceId: input.workspaceId, grantedAt: input.grantedAt,
      }, input.signal);
      assertCurrent();
      if (current.status !== "described") return null;
      const parsed = sourceSchema.parse({ ...current.source, baseCommitSha: input.baseCommitSha });
      const source = Object.freeze({ ...parsed, root: Object.freeze(parsed.root) });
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
      directory = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      const selected = await directory.stat({ bigint: true });
      if (!sameDirectory(selected, await lstat(path, { bigint: true }), actorUid) || await realpath(path) !== path) {
        throw new Error("The selected parent folder changed");
      }
      assertCurrent();
      if (this.closing.size) throw new Error("A previous worktree destination is still closing");
      const id = randomBytes(16).toString("hex");
      const folderName = `legioncode-worktree-${id}`;
      const branchName = `legioncode/worktree-${id}`;
      const selectionToken = randomBytes(32).toString("base64url");
      const approval = Object.freeze({
        source,
        operationId: id,
        actorUid,
        utilityGeneration,
        parent: Object.freeze({
          path,
          device: selected.dev.toString(),
          inode: selected.ino.toString(),
          birthtimeNs: selected.birthtimeNs.toString(),
        }),
        folderName,
        branchName,
      });
      this.approvals.issue(selectionToken, { approval, parentDirectory: directory }, senderId, Date.now() + lifetimeMs);
      directory = undefined;
      return { selectionToken, parentName: basename(path), folderName, branchName };
    } finally {
      if (this.pending.get(senderId) === original) this.pending.delete(senderId);
      if (directory) await this.close(directory);
    }
  }

  async withConsumedParent<T>(input: {
    token: string;
    senderId: number;
    supervisor: WorktreeSupervisor;
    broker: Pick<MacHostBrokerClient, "generation" | "observeWorktreePair">;
    signal: AbortSignal;
    assertCurrent(): void;
  }, use: (authority: ActiveParentLoan) => Promise<Readonly<{ result: T; loanClosed: true }>>): Promise<T | null> {
    const { token, senderId, broker } = input;
    if (this.pending.has(senderId) || this.closing.size) return null;
    input.assertCurrent();
    const held = this.approvals.consume(token, senderId);
    if (!held) return null;
    const original = { cancelled: false };
    this.pending.set(senderId, original);
    const { approval, parentDirectory } = held;
    let loanClosed = true;
    const assertCurrent = () => {
      input.signal.throwIfAborted();
      input.assertCurrent();
      if (original.cancelled || this.pending.get(senderId) !== original ||
          input.supervisor.worktreeSourceGeneration() !== approval.utilityGeneration)
        throw new Error("The worktree destination selection was interrupted");
    };
    const parentCurrent = async () => {
      const parent = await parentDirectory.stat({ bigint: true });
      return sameDirectory(parent, await lstat(approval.parent.path, { bigint: true }), approval.actorUid) &&
        parent.dev.toString() === approval.parent.device && parent.ino.toString() === approval.parent.inode &&
        parent.birthtimeNs.toString() === approval.parent.birthtimeNs &&
        await realpath(approval.parent.path) === approval.parent.path;
    };
    try {
      assertCurrent();
      if (broker.generation !== approval.source.brokerGeneration || process.geteuid?.() !== approval.actorUid) return null;
      const current = await input.supervisor.worktreeSource({
        type: "worktree-source", mode: "describe", workspaceId: approval.source.workspaceId, grantedAt: approval.source.grantedAt,
      }, input.signal);
      if (current.status !== "described" || !sameSource(approval.source, { ...current.source, baseCommitSha: approval.source.baseCommitSha }))
        return null;
      if (!await parentCurrent()) return null;
      assertCurrent();
      const fields = Object.freeze({
        operationId: approval.operationId,
        actorUid: String(approval.actorUid),
        workspaceId: approval.source.workspaceId,
        grantedAt: approval.source.grantedAt,
        grantGeneration: String(approval.source.grantGeneration),
        repositoryIdentity: approval.source.repositoryIdentity,
        sourceDevice: approval.source.root.device,
        sourceInode: approval.source.root.inode,
        sourceBirthtimeNs: approval.source.root.birthtimeNs,
        baseCommitSha: approval.source.baseCommitSha,
        parentDevice: approval.parent.device,
        parentInode: approval.parent.inode,
        parentBirthtimeNs: approval.parent.birthtimeNs,
      });
      const joinNonce = randomBytes(32).toString("hex");
      loanClosed = false;
      let originalParent: Promise<PromiseSettledResult<void>> | undefined;
      const [source] = await Promise.allSettled([
        input.supervisor.worktreeSource({
          type: "worktree-source", mode: "observe", fields, joinNonce, brokerGeneration: broker.generation,
        }, input.signal, () => {
          assertCurrent();
          originalParent = Promise.allSettled([
            broker.observeWorktreePair({ side: "parent", directory: parentDirectory, fields, joinNonce }),
          ]).then(([closed]) => closed);
        }),
      ]);
      const parent = await originalParent;
      const sourceClosed = source.status === "fulfilled" &&
        (source.value.status === "observed" || (source.value.status === "unavailable" && !source.value.outcomeUnknown));
      const parentClosed = parent?.status === "fulfilled" || (parent?.status === "rejected" &&
        parent.reason instanceof MacHostBrokerError && !parent.reason.outcomeUnknown);
      loanClosed = !originalParent || (sourceClosed && parentClosed);
      if (source.status !== "fulfilled" || source.value.status !== "observed" || parent?.status !== "fulfilled")
        throw new MacHostBrokerError("worktree_pair_unavailable", !sourceClosed || (!!originalParent && !parentClosed));
      if (!await parentCurrent()) return null;
      assertCurrent();
      loanClosed = false;
      const settlement = await use(Object.freeze({ ...held, assertCurrent }));
      if (settlement.loanClosed !== true) throw new Error("The original worktree destination loan did not close");
      loanClosed = true;
      return settlement.result;
    } finally {
      if (this.pending.get(senderId) === original) this.pending.delete(senderId);
      if (loanClosed) await this.close(parentDirectory);
      else this.closing.add(parentDirectory);
    }
  }

  clearForSender(senderId: number): void {
    const pending = this.pending.get(senderId);
    if (pending) pending.cancelled = true;
    this.approvals.clearForSender(senderId);
  }

  clear(): void {
    for (const pending of this.pending.values()) pending.cancelled = true;
    this.approvals.clear();
  }
}
