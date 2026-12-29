import { spawn, type ChildProcess } from "node:child_process";
import { fstatSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { Readable, Writable } from "node:stream";
import { constants as osConstants } from "node:os";
import type { LocalProcessOutput } from "./NativeProcessOutput.js";
import { CommandStream } from "./CommandOutput.js";
import {
  buildSingleProcessMacSandbox,
  SingleProcessMacCapabilityError,
} from "./SingleProcessMacSandbox.js";
import type { SingleExecutableProcessInput } from "./SingleExecutableProcess.js";
import { gitConfigurationHome } from "./GitConfigurationHome.js";
import { CommandScratchError, prepareCommandEnvironment, SYSTEM_PATH } from "./LocalCommandEnvironment.js";
import { parseNativeGitMetadataIdentity } from "./NativeFilesystemBridge.js";

const OUTPUT_BYTES = 64 * 1024;
const WORKSPACE_REVIEW_METADATA_BYTES = 1024 * 1024;
const REVIEWED_PACK_BYTES = 8 * 1024 * 1024;
const DEADLINE_MS = 60_000;
const GRACE_MS = 250;

/** No terminal process truth is available; consumers must not infer clean settlement. */
export class SingleProcessMacLifetimeUncertainError extends Error {
  readonly code = "single_executable_lifetime_uncertain" as const;
  constructor(message: string, cause?: unknown) {
    super(message, { cause });
    this.name = "SingleProcessMacLifetimeUncertainError";
  }
}

/** Only canonical review inventories can exceed the ordinary patch budget. */
function isWorkspaceReviewInventory(input: SingleExecutableProcessInput): boolean {
  if (!input.readOnlyProbe || input.exactGitStdout || input.reviewedGitPack) return false;
  const prefix = [
    "-c", "maintenance.auto=false", "-c", "gc.auto=0", "-c", "core.fsmonitor=false", "--work-tree=.",
  ];
  if (!prefix.every((token, index) => input.args[index] === token)) return false;
  const command = input.args.slice(prefix.length);
  const refInventory = ["for-each-ref", "--count=4097", "--format=%(refname)%00%(symref)", "refs/heads", "refs/remotes"];
  if (command.length === refInventory.length && refInventory.every((token, index) => command[index] === token)) return true;
  const diff = ["--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", "--no-renames"];
  if (!diff.every((token, index) => command[index] === token)) return false;
  const [format, nul, commit, terminator, ...rest] = command.slice(diff.length);
  return (format === "--name-status" || format === "--numstat") && nul === "-z" &&
    commit !== undefined && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/u.test(commit) && terminator === "--" && rest.length === 0;
}

type Receipt = {
  preStart: boolean;
  pid: number;
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
};

/** Private guardian protocol. Neither stdout nor stderr carries settlement truth. */
export class GuardianProcess {
  readonly result: Promise<LocalProcessOutput>;
  private readonly guardian: ChildProcess;
  private readonly control: Writable;
  private readonly assertBeforeGitStart: (() => void) | undefined;
  private receipt: Receipt | undefined;
  private targetPid: number | undefined;
  private closed = false;
  private statusClosed = false;
  private cleanGuardianExit = false;
  private uncertain = false;
  private stopped = false;
  private exactOutput: Uint8Array | undefined;

  get exactStdout(): Uint8Array | undefined {
    return this.exactOutput;
  }

  constructor(input: SingleExecutableProcessInput) {
    if (process.platform !== "darwin")
      throw new SingleProcessMacCapabilityError(
        "Single-executable no-fork commands require Darwin Seatbelt",
      );
    input.signal.throwIfAborted();
    if (input.assertBeforeGitStart !== undefined &&
        (typeof input.assertBeforeGitStart !== "function" ||
          input.commonGitFence === undefined || input.trustedGitContext === undefined))
      throw new SingleProcessMacCapabilityError("A guarded Git start requires the original common writer loan");
    this.assertBeforeGitStart = input.assertBeforeGitStart;
    const gitStartDeadlineNs = input.gitStartDeadlineNs;
    if (gitStartDeadlineNs !== undefined) {
      // The pinned Electron 40.10.2 runtime uses libuv 1.51.0. On supported
      // macOS versions it and libuv 1.46.0 both read mach_continuous_time().
      if (
        (process.versions.uv !== "1.51.0" && process.versions.uv !== "1.46.0") ||
        this.assertBeforeGitStart === undefined ||
        typeof gitStartDeadlineNs !== "bigint" ||
        gitStartDeadlineNs <= 0n ||
        gitStartDeadlineNs > 0xffff_ffff_ffff_ffffn
      ) {
        throw new SingleProcessMacCapabilityError(
          "The saved-commit native deadline is unavailable",
        );
      }
    }
    if (input.exactGitStdout !== undefined &&
        (input.exactGitStdout !== true || input.readOnlyProbe !== true))
      throw new SingleProcessMacCapabilityError("Exact stdout requires the protected Git read profile");
    if (input.readOnlyProbe !== undefined && input.readOnlyProbe !== true) {
      throw new SingleProcessMacCapabilityError(
        "Unsupported read-only Git probe policy",
      );
    }
    try {
      if (
        typeof input.processHelperPath !== "string" ||
        !isAbsolute(input.processHelperPath) ||
        input.processHelperPath.includes("\0") ||
        realpathSync(input.processHelperPath) !== input.processHelperPath ||
        !statSync(input.processHelperPath).isFile()
      ) {
        throw new SingleProcessMacCapabilityError(
          "A trusted canonical process helper is required",
        );
      }
    } catch (error) {
      if (error instanceof SingleProcessMacCapabilityError) throw error;
      throw new SingleProcessMacCapabilityError(
        "The trusted process helper is unavailable",
        error,
      );
    }
    const reviewedPack = input.reviewedGitPack;
    let args = input.args;
    let gitStdin = input.stdin;
    if (reviewedPack !== undefined) {
      const { gitDirectory, commitSha, parentSha } = reviewedPack;
      const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})(?![\s\S])/u;
      if (input.readOnlyProbe !== true || input.exactGitStdout !== true ||
          input.args.length !== 0 || input.stdin !== undefined ||
          !isAbsolute(gitDirectory) || !oid.test(commitSha) || !oid.test(parentSha) ||
          commitSha.length !== parentSha.length || commitSha === parentSha)
        throw new SingleProcessMacCapabilityError("Invalid reviewed Git pack request");
      args = [
        "--no-replace-objects", "-c", "maintenance.auto=false", "-c", "gc.auto=0",
        "-c", "core.fsmonitor=false", `--git-dir=${gitDirectory}`,
        "pack-objects", "--stdout", "--revs", "--threads=1", "--window=0",
        "--no-sparse", "--no-use-bitmap-index", "--no-reuse-delta",
      ];
      // The publishing receiver only has the approved parent's snapshot.
      gitStdin = `--shallow ${parentSha}\n${commitSha}\n^${parentSha}\n`;
    }
    if (
      !isAbsolute(input.executable) ||
      input.executable.includes("\0") ||
      Buffer.byteLength(input.executable) > 4_096 ||
      args.length > 255 ||
      args.some(
        (arg) =>
          typeof arg !== "string" ||
          arg.includes("\0") ||
          Buffer.byteLength(arg) > 4_096,
      )
    ) {
      throw new SingleProcessMacCapabilityError(
        "Invalid single-executable argv",
      );
    }
    const sandbox = buildSingleProcessMacSandbox(
      input.executable,
      input.sandbox,
      input.readOnlyProbe,
    );
    // The descriptor is the authority. Absolute cwd is made relative only
    // lexically; the C helper walks every component from FD5 without following
    // symlinks or reopening the root pathname.
    if (
      typeof input.cwd !== "string" ||
      input.cwd.length === 0 ||
      input.cwd.includes("\0") ||
      input.cwd.includes("\\") ||
      (isAbsolute(input.cwd) && resolve(input.cwd) !== input.cwd)
    ) {
      throw new SingleProcessMacCapabilityError(
        "Unsupported held-root cwd spelling",
      );
    }
    const cwdRelative =
      input.cwd === "."
        ? ""
        : isAbsolute(input.cwd)
          ? relative(input.sandbox.filesystemRoot, input.cwd)
          : input.cwd;
    if (
      isAbsolute(cwdRelative) ||
      Buffer.byteLength(cwdRelative) > 4_096 ||
      (cwdRelative !== "" &&
        cwdRelative
          .split("/")
          .some(
            (part) =>
              !part ||
              part === "." ||
              part === ".." ||
              Buffer.byteLength(part) > 255,
          ))
    ) {
      throw new SingleProcessMacCapabilityError(
        "Cwd must be a no-follow relative directory within the held workspace",
      );
    }
    try {
      if (
        !Number.isSafeInteger(input.cwdFd) ||
        input.cwdFd < 3 ||
        !fstatSync(input.cwdFd).isDirectory()
      ) {
        throw new SingleProcessMacCapabilityError(
          "The held workspace directory descriptor is required",
        );
      }
    } catch (error) {
      if (error instanceof SingleProcessMacCapabilityError) throw error;
      throw new SingleProcessMacCapabilityError(
        "The held workspace directory descriptor is unavailable",
        error,
      );
    }
    const gitEnvironment: Record<string, string> = {};
    const privateGit =
      input.environment !== undefined || gitStdin !== undefined;
    if (
      input.readOnlyProbe &&
      (!privateGit ||
        !input.trustedGitContext ||
        input.environment?.GIT_OPTIONAL_LOCKS !== "0" ||
        input.environment?.GIT_INDEX_FILE !== undefined ||
        input.stdin !== undefined)
    ) {
      throw new SingleProcessMacCapabilityError(
        "Read-only probes require canonical Git context without stdin or index selection",
      );
    }
    if (input.readOnlyProbe) {
      try {
        if (
          realpathSync(input.executable) !== input.executable ||
          !statSync(input.executable).isFile()
        ) {
          throw new Error("Noncanonical executable");
        }
      } catch (error) {
        throw new SingleProcessMacCapabilityError(
          "Read-only Git requires its canonical selected executable",
          error,
        );
      }
    }
    const maximumDeadline = privateGit ? 30_000 : DEADLINE_MS;
    const deadlineMs = input.timeoutMs ?? maximumDeadline;
    if (
      !Number.isSafeInteger(deadlineMs) ||
      deadlineMs < 1 ||
      deadlineMs > maximumDeadline
    ) {
      throw new SingleProcessMacCapabilityError(
        "Unsupported bounded Git command timeout",
      );
    }
    if (privateGit) {
      const context = input.trustedGitContext;
      try {
        if (
          !context ||
          Object.keys(context).some(
            (key) =>
              ![
                "homeDirectory",
                "temporaryDirectory",
                "xdgConfigHome",
              ].includes(key),
          )
        )
          throw new Error("Missing or unsupported private Git context");
        for (const path of [
          context.homeDirectory,
          context.temporaryDirectory,
        ]) {
          if (
            typeof path !== "string" ||
            !isAbsolute(path) ||
            path.includes("\0") ||
            Buffer.byteLength(path) > 4_096 ||
            realpathSync(path) !== path ||
            !statSync(path).isDirectory()
          )
            throw new Error(
              "Private Git context requires canonical directories",
            );
        }
        gitEnvironment.HOME = context.homeDirectory;
        gitEnvironment.TMPDIR = context.temporaryDirectory;
        const xdg = gitConfigurationHome(context.xdgConfigHome);
        if (xdg !== undefined) gitEnvironment.XDG_CONFIG_HOME = xdg;
      } catch (error) {
        throw new SingleProcessMacCapabilityError(
          "Trusted private Git configuration context is unavailable",
          error,
        );
      }
      for (const [key, value] of Object.entries(input.environment ?? {})) {
        if (
          !["GIT_INDEX_FILE", "GIT_OPTIONAL_LOCKS"].includes(key) ||
          typeof value !== "string" ||
          value.includes("\0") ||
          Buffer.byteLength(value) > 4_096 ||
          (key === "GIT_OPTIONAL_LOCKS" && value !== "0")
        ) {
          throw new SingleProcessMacCapabilityError(
            "Unsupported private Git environment override",
          );
        }
        gitEnvironment[key] = value;
      }
      if (
        gitStdin !== undefined &&
        (typeof gitStdin !== "string" ||
          Buffer.byteLength(gitStdin) > 8 * 1024 * 1024)
      ) {
        throw new SingleProcessMacCapabilityError(
          "Canonical Git stdin exceeds its supported bound",
        );
      }
    } else if (input.trustedGitContext !== undefined) {
      throw new SingleProcessMacCapabilityError(
        "Private Git context requires canonical Git invocation",
      );
    }
    const writerLeaseFd = input.writerLease?.fd;
    if (input.writerLease !== undefined) {
      try {
        if (
          !Number.isSafeInteger(writerLeaseFd) ||
          typeof writerLeaseFd !== "number" ||
          writerLeaseFd < 3 ||
          !fstatSync(writerLeaseFd).isFile()
        ) {
          throw new SingleProcessMacCapabilityError(
            "A valid private writer-fence descriptor is required",
          );
        }
      } catch (error) {
        if (error instanceof SingleProcessMacCapabilityError) throw error;
        throw new SingleProcessMacCapabilityError(
          "The private writer-fence descriptor is unavailable",
          error,
        );
      }
    }
    let commonGit: { fds: readonly [number, number]; metadataIdentity: string } | undefined;
    if (input.commonGitFence !== undefined) {
      try {
        const {
          directoryFd,
          directoryIdentity,
          writerLeaseFd: commonLeaseFd,
          metadataIdentity,
        } = input.commonGitFence;
        const descriptors = [input.cwdFd, writerLeaseFd, directoryFd, commonLeaseFd];
        if (!privateGit || input.readOnlyProbe || this.assertBeforeGitStart === undefined || cwdRelative !== "" ||
            typeof writerLeaseFd !== "number" ||
            !Number.isSafeInteger(directoryFd) || directoryFd < 3 ||
            !Number.isSafeInteger(commonLeaseFd) || commonLeaseFd < 3 ||
            new Set(descriptors).size !== descriptors.length) {
          throw new Error("Both independent writer-fence descriptor pairs are required");
        }
        const root = fstatSync(input.cwdFd, { bigint: true });
        const rootLease = fstatSync(writerLeaseFd, { bigint: true });
        const common = fstatSync(directoryFd, { bigint: true });
        const commonLease = fstatSync(commonLeaseFd, { bigint: true });
        if (!common.isDirectory() || !commonLease.isFile() ||
            common.dev !== directoryIdentity.device || common.ino !== directoryIdentity.inode ||
            (directoryIdentity.birthtimeNs !== undefined && common.birthtimeNs !== directoryIdentity.birthtimeNs) ||
            (common.dev === root.dev && common.ino === root.ino) ||
            (commonLease.dev === rootLease.dev && commonLease.ino === rootLease.ino)) {
          throw new Error("The held common directory or writer fence changed");
        }
        commonGit = {
          fds: [directoryFd, commonLeaseFd],
          metadataIdentity: parseNativeGitMetadataIdentity(metadataIdentity),
        };
      } catch (error) {
        throw new SingleProcessMacCapabilityError("The common Git writer-fence loan is unavailable", error);
      }
    }
    input.signal.throwIfAborted();
    let scratch: ReturnType<typeof prepareCommandEnvironment> | undefined;
    try {
      if (!privateGit) scratch = prepareCommandEnvironment(input.sandbox.filesystemRoot);
    } catch (error) {
      throw new CommandScratchError("setup", error);
    }
    this.guardian = spawn(
      input.processHelperPath,
      [
        "--timeout-ms",
        String(deadlineMs),
        ...(gitStartDeadlineNs === undefined
          ? []
          : ["--git-start-deadline-ns", gitStartDeadlineNs.toString()]),
        "--term-grace-ms",
        String(GRACE_MS),
        "--cwd-fd",
        "5",
        ...(cwdRelative === "" ? [] : ["--cwd-relative", cwdRelative]),
        ...(writerLeaseFd === undefined ? [] : ["--lease-fd", "6"]),
        ...(commonGit
          ? [
              "--common-dir-fd",
              "7",
              "--common-lease-fd",
              "8",
              "--git-metadata-identity",
              commonGit.metadataIdentity,
            ]
          : []),
        "--profile",
        scratch ? sandbox.profile + "\n" + scratch.profile : sandbox.profile,
        "--",
        input.executable,
        ...args,
      ],
      {
        detached: true,
        env: scratch?.env ?? {
          PATH: SYSTEM_PATH,
          LANG: "C.UTF-8",
          ...gitEnvironment,
        },
        // The guardian retains the original fence open descriptions through
        // waitpid. Its target closes them before exec.
        stdio: [
          gitStdin === undefined ? "ignore" : "pipe",
          "pipe",
          "pipe",
          "pipe",
          "pipe",
          input.cwdFd,
          ...(writerLeaseFd === undefined ? [] : [writerLeaseFd]),
          ...(commonGit?.fds ?? []),
        ],
      },
    );
    // spawn can return a ChildProcess with missing pipes and report EMFILE or
    // ENFILE asynchronously. Install the failure observer before validation.
    this.guardian.on("error", () => {
      this.uncertain = true;
    });
    const stdoutStream = this.guardian.stdout;
    const stderrStream = this.guardian.stderr;
    const control = this.guardian.stdio[3];
    const status = this.guardian.stdio[4];
    if (
      !(stdoutStream instanceof Readable) ||
      !(stderrStream instanceof Readable) ||
      !(control instanceof Writable) ||
      !(status instanceof Readable)
    ) {
      for (const stream of this.guardian.stdio) {
        stream?.on("error", () => {
          this.uncertain = true;
        });
        // Drain available output/status without closing FD4 under the guardian.
        if (stream instanceof Readable && stream !== control) stream.resume();
      }
      if (control instanceof Writable) control.end("C");
      throw new SingleProcessMacCapabilityError(
        "Process guardian channels could not be established",
      );
    }
    this.control = control;
    this.result = new Promise((resolve, reject) => {
      let stdout: Buffer = Buffer.alloc(0);
      let stderr: Buffer = Buffer.alloc(0);
      // Private Git protocols require byte-exact data or explicit rejection.
      const output = privateGit ? null : {
        stdout: new CommandStream(OUTPUT_BYTES),
        stderr: new CommandStream(OUTPUT_BYTES),
      };
      const packChunks: Buffer[] = [];
      let packBytes = 0;
      let truncated = false;
      let statusBuffer = "";
      let statusBytes = 0;
      let settled = false;
      let inputFailure: Error | undefined;
      let progressFailed = false;
      let inputSettled = gitStdin === undefined;
      const rejectUncertain = (message: string, cause?: unknown) => {
        this.uncertain = true;
        this.stop();
        if (!settled) {
          settled = true;
          clearTimeout(watchdog);
          input.signal.removeEventListener("abort", abort);
          reject(new SingleProcessMacLifetimeUncertainError(message, cause));
        }
      };
      const finish = () => {
        if (!this.closed || !this.statusClosed || !inputSettled) return;
        clearTimeout(watchdog);
        input.signal.removeEventListener("abort", abort);
        if (settled) return;
        if (
          this.uncertain ||
          !this.cleanGuardianExit ||
          !this.receipt ||
          statusBuffer !== ""
        ) {
          rejectUncertain(
            "Process guardian exit was not verified by a complete terminal receipt",
          );
          return;
        }
        settled = true;
        // Never remove files while the process might still be running.
        try {
          scratch?.dispose();
        } catch (error) {
          reject(new CommandScratchError("cleanup", error));
          return;
        }
        if (progressFailed) {
          reject(new Error("Command output observer failed"));
          return;
        }
        if (inputFailure) {
          reject(
            new SingleProcessMacCapabilityError(
              "Canonical Git stdin could not be delivered",
              inputFailure,
            ),
          );
          return;
        }
        if (input.exactGitStdout && !truncated)
          this.exactOutput = reviewedPack ? Buffer.concat(packChunks, packBytes) : stdout;
        const captured = output && { stdout: output.stdout.capture(), stderr: output.stderr.capture() };
        resolve({
          exitCode: this.receipt.exitCode,
          signal: this.receipt.signal,
          stdout: input.exactGitStdout ? "" : captured?.stdout.text ?? stdout.toString("utf8"),
          stderr: captured?.stderr.text ?? stderr.toString("utf8"),
          ...(output && captured ? {
            captureGaps: { stdout: captured.stdout.gap, stderr: captured.stderr.gap },
            preStart: this.receipt.preStart,
            stdoutBytes: output.stdout.bytes,
            stderrBytes: output.stderr.bytes,
          } : {}),
          truncated: truncated || Boolean(output?.stdout.truncated || output?.stderr.truncated),
          timedOut: this.receipt.timedOut,
          outputClosed: false,
        });
      };
      const stdoutLimit = isWorkspaceReviewInventory(input) ? WORKSPACE_REVIEW_METADATA_BYTES : OUTPUT_BYTES;
      const append = (target: Buffer, chunk: Buffer, limit: number) => {
        const remaining = limit - target.length;
        if (chunk.length > remaining) truncated = true;
        return remaining > 0
          ? Buffer.concat([target, chunk.subarray(0, remaining)])
          : target;
      };
      stdoutStream.on("data", (chunk: Buffer) => {
        if (output) {
          output.stdout.append(chunk);
          if (input.onStdout && !progressFailed) {
            try { input.onStdout(chunk); }
            catch {
              progressFailed = true;
              this.stop();
            }
          }
          return;
        }
        if (reviewedPack) {
          if (chunk.length > REVIEWED_PACK_BYTES - packBytes) {
            truncated = true;
            this.stop();
          } else if (!truncated) {
            packChunks.push(chunk);
            packBytes += chunk.length;
          }
          return;
        }
        stdout = append(stdout, chunk, stdoutLimit);
      });
      stderrStream.on("data", (chunk: Buffer) => {
        if (output) return output.stderr.append(chunk);
        stderr = append(stderr, chunk, OUTPUT_BYTES);
      });
      status.on("data", (chunk: Buffer) => {
        statusBytes += chunk.length;
        if (chunk.some((byte) => byte > 127 || byte === 0)) {
          rejectUncertain("Process guardian status was not ASCII");
          return;
        }
        if (statusBytes > 1_024) {
          rejectUncertain("Process guardian status exceeded its bound");
          return;
        }
        statusBuffer += chunk.toString("ascii");
        let newline: number;
        while ((newline = statusBuffer.indexOf("\n")) !== -1) {
          const line = statusBuffer.slice(0, newline);
          statusBuffer = statusBuffer.slice(newline + 1);
          try {
            this.acceptStatus(line);
          } catch (error) {
            rejectUncertain("Process guardian status was invalid", error);
            return;
          }
        }
      });
      status.once("end", () => {
        this.statusClosed = true;
        finish();
      });
      for (const stream of [stdoutStream, stderrStream, status, control]) {
        stream.on("error", (error) =>
          rejectUncertain("Process guardian channel failed", error),
        );
      }
      this.guardian.once("error", (error) =>
        rejectUncertain("Process guardian could not be launched", error),
      );
      this.guardian.once("exit", (code, signal) => {
        this.cleanGuardianExit = code === 0 && signal === null;
      });
      this.guardian.once("close", () => {
        this.closed = true;
        finish();
      });
      const abort = () => this.stop();
      input.signal.addEventListener("abort", abort, { once: true });
      // The C guardian owns the real deadline even after this host disappears.
      // This watchdog only bounds Node's wait; it never manufactures exit proof.
      const watchdog = setTimeout(
        () => {
          rejectUncertain(
            "Process guardian terminal receipt did not arrive before the bound",
          );
          stdoutStream.destroy();
          stderrStream.destroy();
          status.destroy();
        },
        deadlineMs + GRACE_MS + 2_000,
      );
      watchdog.unref();
      if (gitStdin !== undefined) {
        const stdin = this.guardian.stdin;
        if (!(stdin instanceof Writable))
          rejectUncertain("Canonical Git stdin channel is unavailable");
        else {
          // Data only, never executable code. Wait for terminal proof even if
          // the target closes input early; input errors are not exit evidence.
          stdin.on("error", (error) => {
            inputFailure = error;
            inputSettled = true;
            finish();
          });
          stdin.once("finish", () => {
            inputSettled = true;
            finish();
          });
          stdin.once("close", () => {
            if (!inputSettled)
              inputFailure = new Error(
                "Canonical Git stdin closed before delivery completed",
              );
            inputSettled = true;
            finish();
          });
          stdin.end(gitStdin);
        }
      }
      if (input.signal.aborted) this.stop();
    });
  }

  stop(): void {
    if (this.stopped || this.closed || this.receipt) return;
    this.stopped = true;
    // Closing this pipe is also the owner-loss signal when the utility host dies.
    // Never kill the guardian: it must keep ownership until waitpid completes.
    this.control.end("C");
  }

  get quiescent(): boolean {
    return (
      this.closed &&
      this.statusClosed &&
      this.cleanGuardianExit &&
      !!this.receipt &&
      !this.uncertain
    );
  }

  private acceptStatus(line: string): void {
    const decoded: unknown = JSON.parse(line);
    if (!decoded || typeof decoded !== "object" || Array.isArray(decoded))
      throw new Error("Invalid guardian receipt");
    const record = decoded as Record<string, unknown>;
    if (
      record.v !== 1 ||
      typeof record.pid !== "number" ||
      !Number.isSafeInteger(record.pid) ||
      record.pid < 1
    ) {
      throw new Error("Invalid guardian version or PID");
    }
    const keys = Object.keys(record).sort().join(",");
    if (record.event === "started") {
      if (
        keys !== "event,gated,pid,v" ||
        record.gated !== true ||
        this.targetPid !== undefined ||
        this.receipt
      ) {
        throw new Error("Duplicate or invalid guardian started receipt");
      }
      this.targetPid = record.pid;
      // Only the trusted, validated stopped-child receipt can release exec.
      // Never send a newline: every byte other than the first G cancels.
      if (!this.stopped && !this.uncertain) {
        try {
          this.assertBeforeGitStart?.();
        } catch {
          // C keeps the native guardian responsible for reaping the stopped
          // target. No permission to exec was sent for this original child.
          this.stop();
          return;
        }
        this.control.write("G");
      }
      return;
    }
    const preStart = this.targetPid === undefined;
    const terminalKeys = preStart
      ? "event,exitCode,pid,preStart,reason,signal,v,wait"
      : "event,exitCode,pid,reason,signal,v,wait";
    if (
      record.event !== "terminal" ||
      keys !== terminalKeys ||
      (preStart && record.preStart !== true) ||
      this.receipt ||
      (this.targetPid !== undefined && record.pid !== this.targetPid) ||
      typeof record.reason !== "string" ||
      ![
        "exited",
        "cancelled",
        "owner_lost",
        "deadline",
        "guardian_error",
        "guardian_signal",
      ].includes(record.reason)
    ) {
      throw new Error("Invalid guardian terminal receipt");
    }
    if (preStart) {
      // C may reap a setup failure or cancellation before reaching SIGSTOP.
      // Require its explicit pre-start receipt: no G was sent and only an
      // observed failure/signal can settle before the stopped-child handshake.
      if (
        !(record.wait === "exited" && record.exitCode === 126) &&
        record.wait !== "signaled"
      ) {
        throw new Error(
          "Unexpected successful guardian terminal receipt before exec gate",
        );
      }
      this.targetPid = record.pid;
    }
    if (record.wait === "exited") {
      if (
        typeof record.exitCode !== "number" ||
        !Number.isSafeInteger(record.exitCode) ||
        record.exitCode < 0 ||
        record.exitCode > 255 ||
        record.signal !== null
      )
        throw new Error("Invalid guardian exit status");
      this.receipt = {
        preStart,
        pid: record.pid,
        exitCode: record.exitCode,
        signal: null,
        timedOut: record.reason === "deadline",
      };
      return;
    }
    if (
      record.wait !== "signaled" ||
      record.exitCode !== null ||
      typeof record.signal !== "number" ||
      !Number.isSafeInteger(record.signal) ||
      record.signal < 1
    )
      throw new Error("Invalid guardian signal status");
    const signal = Object.entries(osConstants.signals).find(
      ([, value]) => value === record.signal,
    )?.[0];
    if (!signal) throw new Error("Unknown guardian terminal signal");
    this.receipt = {
      preStart,
      pid: record.pid,
      exitCode: null,
      signal,
      timedOut: record.reason === "deadline",
    };
  }
}
