import {
  diffGitWorkspaceSnapshots,
  type GitCommandExecutionInput,
  type GitCommandExecutionResult,
  type GitDiffResult,
} from "@repo/git-service";
import {
  NativeCheckoutBootstrapIntentSchema,
  NativeCheckoutGitIdentitySchema,
  NativeCheckoutGitSnapshotReceiptSchema,
  type NativeCheckoutBootstrapIntent,
  type NativeCheckoutGitSnapshotReceipt,
} from "@repo/worker-protocol/private/native-checkout-bootstrap";

// Match Brain's canonical turn-artifact byte ceiling before returning the diff.
const maxDiffBytes = 5_000_000;
const encoder = new TextEncoder();

export async function diffNativeCheckoutSnapshots(
  input: {
    readonly intent: NativeCheckoutBootstrapIntent;
    readonly start: NativeCheckoutGitSnapshotReceipt;
    readonly terminal: NativeCheckoutGitSnapshotReceipt;
  },
  physical: {
    readIdentity(): Promise<unknown>;
    /** Runs the fixed protected read-only profile. The runner owns Git globals
     * and transport closure, including suppression of lazy fetches. */
    execute(command: GitCommandExecutionInput & { readonly readOnlyProbe: true }): Promise<
      GitCommandExecutionResult & { readonly originalTransportSettled: true }
    >;
  },
): Promise<GitDiffResult> {
  const parsedIntent = NativeCheckoutBootstrapIntentSchema.safeParse(input.intent);
  const parsedStart = NativeCheckoutGitSnapshotReceiptSchema.safeParse(input.start);
  const parsedTerminal = NativeCheckoutGitSnapshotReceiptSchema.safeParse(input.terminal);
  if (!parsedIntent.success || !parsedStart.success || !parsedTerminal.success) throw unavailable();
  const { root, workingBranch, checkoutId, authorizedCommitId, authorizedTreeId } = parsedIntent.data;
  const start = parsedStart.data;
  const terminal = parsedTerminal.data;
  const binding = JSON.stringify(start.binding);
  const trees = [start.treeSha, terminal.treeSha] as const;
  if (checkoutId === "." || checkoutId === ".." || start.phase !== "start" || terminal.phase !== "terminal" ||
      start.checkoutId !== checkoutId || terminal.checkoutId !== checkoutId || start.operationId === terminal.operationId ||
      binding !== JSON.stringify(terminal.binding) ||
      start.headSha !== authorizedCommitId || terminal.headSha !== authorizedCommitId ||
      start.treeSha !== authorizedTreeId) {
    throw unavailable();
  }

  const readIdentity = async () => {
    const observed = NativeCheckoutGitIdentitySchema.safeParse(await physical.readIdentity());
    if (!observed.success || JSON.stringify(observed.data.binding) !== binding ||
        observed.data.branch !== workingBranch || observed.data.tipSha !== authorizedCommitId) throw unavailable();
    return JSON.stringify(observed.data);
  };
  const before = await readIdentity();
  let outputBytes = 0;
  const execute = async (args: readonly string[]) => {
    const result = await physical.execute({ cwd: root, args, readOnlyProbe: true });
    if (result.originalTransportSettled !== true || result.exitCode !== 0 || result.stderr !== "" ||
        result.indexPublication !== undefined || result.artifactConflict !== undefined ||
        result.commitSha !== undefined || result.branchName !== undefined) throw unavailable();
    outputBytes += encoder.encode(result.stdout).byteLength;
    if (outputBytes > maxDiffBytes) throw new Error("NATIVE_CHECKOUT_DIFF_TOO_LARGE");
    return result;
  };
  for (const tree of new Set(trees)) {
    if ((await execute(["cat-file", "-t", tree])).stdout !== "tree\n") throw unavailable();
  }

  const diffModes = [
    ["--name-status", "--find-renames"],
    ["--numstat", "--find-renames"],
    ["--no-ext-diff", "--find-renames", "--binary"],
  ] as const;
  const workspace = { runId: start.binding.runId, filesystemRoot: root };
  const diff = await diffGitWorkspaceSnapshots({
    async execute(command) {
      const mode = diffModes.find(flags => {
        const expected = ["diff", ...flags, ...trees];
        return command.args.length === expected.length &&
          expected.every((argument, index) => command.args[index] === argument);
      });
      if (!mode || command.cwd !== root || command.runId !== workspace.runId) throw unavailable();
      // Rebuild the argv from the verified pair and approved modes.
      const flags = mode[0] === "--no-ext-diff"
        ? ["--no-textconv", ...mode] : ["--no-ext-diff", "--no-textconv", ...mode];
      return await execute(["diff", ...flags, ...trees, "--"]);
    },
  }, {
    workspace,
    start: { ...workspace, headSha: start.headSha, treeId: start.treeSha },
    terminal: { ...workspace, headSha: terminal.headSha, treeId: terminal.treeSha },
  });
  if (await readIdentity() !== before) throw unavailable();
  if (encoder.encode(JSON.stringify({ kind: "diff", diff })).byteLength > maxDiffBytes)
    throw new Error("NATIVE_CHECKOUT_DIFF_TOO_LARGE");
  return diff;
}

function unavailable(): Error {
  return new Error("NATIVE_CHECKOUT_SNAPSHOT_DIFF_UNAVAILABLE");
}
