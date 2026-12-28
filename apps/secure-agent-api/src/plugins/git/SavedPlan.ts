import type { PlanAccess } from "../../runtime/Sandbox";
import type { SavedBuildIntent, SavedPlanIntent } from "@repo/worker-protocol/private/native-checkout-bootstrap";
import type { Sandbox as PhysicalSandbox } from "../../runtime/Sandbox";
import type { Env } from "../../index";
import type { Sandbox } from "../../ports/Sandbox";
import { RestoreIndexId, type OriginalRestore, type RestoreCommand } from "../../schemas/original-restore";
import { GitPlugin } from "../GitPlugin";
import { verifyRestoreBase, type RestoreOperation } from "./OriginalRestore";
import { SandboxGitCommandExecutor } from "./SandboxGitCommandExecutor";

type Box = ReturnType<Env["Sandbox"]["getByName"]>;
type Dispatch = (input: RestoreCommand, options: { borrowedLease: true }) => ReturnType<Sandbox["execIfRunning"]>;

export function restoreOperation(evidence: OriginalRestore, patch: string, dispatch: Dispatch): RestoreOperation {
  return {
    evidence,
    async reserveIndex() {
      const result = await dispatch({ action: "restore", phase: "reserve" }, { borrowedLease: true });
      if (result.exitCode !== 0) throw new Error("Original index reservation failed");
      return RestoreIndexId.parse(result.stdout);
    },
    async dispatch(phase, index) {
      const result = await dispatch({ action: "restore", phase, index, patch }, { borrowedLease: true });
      if (result.exitCode !== 0) throw new Error("Original restoration failed");
    },
  };
}

export function publishedSandbox(box: Box, access: PlanAccess): Sandbox {
  const exec: Sandbox["exec"] = (argv, options) => box.execIfRunning(argv, options, access);
  return {
    exec, execIfRunning: exec, readFile: path => box.readFile(path, access),
    writeFile: (path, content) => box.writeFile(path, content, access),
    destroy: () => box.closePlan(access),
  };
}

interface Preparation {
  restoration: OriginalRestore; patch: string; gitToken: string;
  custody: string; generation: string; requestId: string; deadline: number; confirm(): Promise<void>; confirmMutation(): Promise<void>;
}

export function prepareSavedPlan(box: Box, input: Preparation & { intent: SavedPlanIntent }) {
  return prepareCheckout(box, input);
}

type PhysicalCommands = Pick<PhysicalSandbox, "execOriginal" | "settleOriginal" | "reconcileOriginal">;

export function prepareSavedBuild(box: PhysicalCommands, input: Preparation & { intent: SavedBuildIntent }) {
  return prepareCheckout(box, input);
}

async function prepareCheckout(box: Box | PhysicalCommands, input: Preparation & { intent: SavedPlanIntent | SavedBuildIntent }) {
  const { intent, custody, generation, requestId, confirm, deadline } = input;
  const { workspaceScope, repository } = intent;
  const { runId, root } = workspaceScope;
  const startPoint = repository.authorizedCommitId;
  const deny = async () => { throw new Error("Private checkout requires a bound Git command"); };
  const stages = [
    { action: "git_clone", url: "https://github.com/" + repository.owner + "/" + repository.name + ".git",
      token: input.gitToken, startPoint },
    { action: "git_branch_create", branch: intent.branch, startPoint },
    { action: intent.snapshot.byteLength === 0 ? "verify_base" : "git_restore_progress" },
  ];
  for (const [offset, stage] of stages.entries()) {
    const sequence = offset + 1;
    const restoring = stage.action === "git_restore_progress";
    let commands = 0;
    const pending: Promise<unknown>[] = [];
    const dispatch = (command: string[] | RestoreCommand, options: Parameters<Sandbox["execIfRunning"]>[1]) => {
      const operation = confirm().then(() => box.execOriginal(custody, generation, requestId, sequence,
        ++commands, command, options, Array.isArray(command) ? undefined : input.confirmMutation, restoring ? deadline : undefined));
      pending.push(operation);
      return operation;
    };
    const sandbox: Sandbox = { execIfRunning: dispatch, exec: deny, writeFile: deny, readFile: deny, destroy: deny };
    const plugin = new GitPlugin(restoring ? () => restoreOperation(input.restoration, input.patch, dispatch) : undefined);
    const context = { borrowedLease: true, workspaceScope };
    const git = new SandboxGitCommandExecutor(sandbox, { borrowedLease: true, runId }, "git.restore_progress");
    if (stage.action === "verify_base") {
      await verifyRestoreBase(git, root, intent.checkoutId, () => ({
        headSha: startPoint, treeId: intent.baseTreeSha,
      }));
    } else {
      const index = restoring ? await git.restoreIndexIdentity(root) : undefined;
      const result = await plugin.execute(sandbox, { ...stage, runId }, undefined, context);
      if (!result.success || result.error || (restoring && await git.restoreIndexIdentity(root) !== index))
        throw new Error("Private Git preparation failed");
    }
    // Toolbox completion alone cannot attest that every physical dispatch exited.
    await Promise.all(pending);
    await confirm();
    await box.settleOriginal(custody, generation, requestId, sequence, commands, true);
    if (await box.reconcileOriginal(custody, generation, requestId, sequence) !== "success")
      throw new Error("Private Git settlement unconfirmed");
  }
}
