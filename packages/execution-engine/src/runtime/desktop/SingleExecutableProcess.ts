import type { SingleProcessMacSandbox } from "./SingleProcessMacSandbox.js";
export {
  SingleProcessMacCapabilityError,
  type SingleProcessMacSandbox,
} from "./SingleProcessMacSandbox.js";
import type { LocalProcessOutput } from "./NativeProcessOutput.js";
import type { NativeGitMetadataIdentity } from "./NativeFilesystemBridge.js";
import { GuardianProcess } from "./GuardianProcess.js";
export { SingleProcessMacLifetimeUncertainError } from "./GuardianProcess.js";

export type SingleExecutableProcessInput = {
  /** Absolute executable path. No shell parsing, translation or expansion. */
  executable: string;
  args: readonly string[];
  cwd: string;
  signal: AbortSignal;
  /** Data only for user command progress. Never invoked by private Git profiles. */
  onStdout?: (chunk: Buffer) => void;
  sandbox: SingleProcessMacSandbox;
  /** Trusted packaged guardian path supplied only by the private runtime composition. */
  processHelperPath: string;
  /** Optional private writer-fence open description; never model or renderer input. */
  writerLease?: { readonly fd: number };
  /** Trusted common-Git-directory loan. The guardian retains this second fence
   * and journals the same target on it. No descriptor goes to the executable. */
  commonGitFence?: Readonly<{
    directoryFd: number;
    directoryIdentity: Readonly<{ device: bigint; inode: bigint; birthtimeNs?: bigint }>;
    writerLeaseFd: number;
    metadataIdentity: NativeGitMetadataIdentity;
  }>;
  /** Same original private Git loan; rechecked at the native target's exec gate. */
  assertBeforeGitStart?: () => void;
  /** Absolute Darwin continuous-clock deadline for the saved-commit ref CAS. */
  gitStartDeadlineNs?: bigint;
  /** The same held workspace directory descriptor supplied by the grant owner. */
  cwdFd: number;
  /** Canonical Git owner only; not run_executable/model/renderer inputs. */
  environment?: Readonly<Record<string, string>>;
  stdin?: string;
  /** Private canonical read-only Git invocation only; never model/tool input. */
  readOnlyProbe?: true;
  /** Private retained Git only. Uses the existing guardian output bound. */
  exactGitStdout?: true;
  /** Constructed from a stored, closed saved-commit receipt. No caller argv or stdin. */
  reviewedGitPack?: {
    readonly gitDirectory: string;
    readonly commitSha: string;
    readonly parentSha: string;
  };
  /** Private canonical Git context; required for environment/stdin invocation.
   * Trusted host composition supplies this, never run_executable/model input. */
  trustedGitContext?: {
    readonly homeDirectory: string;
    readonly temporaryDirectory: string;
    readonly xdgConfigHome?: string;
  };
  /** Also drives the independent guardian deadline, never just a JS timer. */
  timeoutMs?: number;
};

export interface SingleProcessMacExecution {
  readonly scope: "single_executable_nofork";
  readonly result: Promise<LocalProcessOutput>;
  readonly quiescent: boolean;
  readonly exactStdout?: Uint8Array;
  stop(): void;
}

/** Shared OS execution port for canonical command and local Git consumers. */
export type SingleProcessMacExecutor = (
  input: SingleExecutableProcessInput,
) => SingleProcessMacExecution;

export const executeSingleProcessMac: SingleProcessMacExecutor = (input) =>
  new SingleExecutableProcess(input);

/**
 * Darwin-only no-fork process primitive with explicit invoking-user host authority.
 * The trusted runtime must validate the canonical tool call, exact attempt,
 * grant, permission and approval, and acquire real capture before calling it.
 */
export class SingleExecutableProcess implements SingleProcessMacExecution {
  readonly scope = "single_executable_nofork" as const;
  private readonly process: GuardianProcess;
  readonly result: Promise<LocalProcessOutput>;

  constructor(input: SingleExecutableProcessInput) {
    this.process = new GuardianProcess(input);
    this.result = this.process.result;
  }

  get exactStdout(): Uint8Array | undefined {
    return this.process.exactStdout;
  }

  stop(): void {
    this.process.stop();
  }

  /** True only after verified guardian receipt, clean guardian exit and closed output. */
  get quiescent(): boolean {
    return this.process.quiescent;
  }
}
