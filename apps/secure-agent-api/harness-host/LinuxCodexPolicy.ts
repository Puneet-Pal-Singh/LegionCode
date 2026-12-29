import { execFile } from "node:child_process";
import { lstat, readFile, realpath, stat, statfs } from "node:fs/promises";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import {
  ProcessSupervisor,
  type HarnessLaunchPolicy,
  type ProcessLaunch,
  type SupervisedProcess,
} from "@repo/harness-core/server";
import { CloudHarnessUnavailableError } from "../src/harness/CloudHarnessAvailability";

const execute = promisify(execFile);
const root = "/opt/legioncode/codex-root";
const env = { PATH: "/usr/bin:/bin", LANG: "C" };
const control = async (...args: string[]) =>
  (
    await execute("/usr/bin/systemctl", args, {
      env,
      timeout: 5000,
      maxBuffer: 4096,
    })
  ).stdout.trim();

type Scope = Parameters<HarnessLaunchPolicy["assertEnforced"]>[0];
type Settlement = Parameters<
  NonNullable<HarnessLaunchPolicy["settleProtectedProcess"]>
>[0];

/** The placement owner retains the dedicated network namespace, immutable
 * minimal root and exclusive checkout mount until physical settlement. */
export interface CodexPlacement {
  readonly leaseId: string;
  readonly workspaceRoot: string;
  readonly instanceDirectory: string;
  readonly executable: string;
  readonly expiresAt: number;
  readonly signal: AbortSignal;
  assertExclusive(): Promise<void>;
  /** Durable native producer barrier. Process exit alone never seals a Turn. */
  seal(input: Settlement): Promise<string | null>;
}

export class LinuxCodexPolicy implements HarnessLaunchPolicy {
  private generation?: string;
  private process?: SupervisedProcess;
  private dispatched = false;
  private readonly supervisor = new ProcessSupervisor(1);

  private readonly cancelled = new AbortController();
  private readonly lifetime: AbortSignal;

  constructor(readonly placement: CodexPlacement) {
    const ttl = placement.expiresAt - Date.now();
    if (!Number.isSafeInteger(ttl) || ttl < 1 || ttl > 3600000)
      throw new CloudHarnessUnavailableError();
    this.lifetime = AbortSignal.any([
      placement.signal,
      this.cancelled.signal,
      AbortSignal.timeout(ttl),
    ]);
  }

  cancel() {
    this.cancelled.abort();
  }

  private get network() {
    return "/run/netns/" + this.placement.leaseId;
  }

  static async assertPlatform() {
    if (
      process.platform !== "linux" ||
      process.arch !== "x64" ||
      (await statfs("/sys/fs/cgroup")).type !== 0x63677270 ||
      (await readFile("/proc/1/comm", "utf8")).trim() !== "systemd" ||
      !(
        parseInt(await control("show", "--property=Version", "--value"), 10) >=
        257
      )
    )
      throw new CloudHarnessUnavailableError();
  }

  async preflight() {
    const p = this.placement;
    if (
      !/^lease_[a-zA-Z0-9_-]+$/.test(p.leaseId) ||
      !/^\/home\/sandbox\/checkouts\/checkout_[a-zA-Z0-9_-]+$/.test(
        p.workspaceRoot,
      ) ||
      !/^\/var\/lib\/legioncode\/instances\/[a-zA-Z0-9_-]+$/.test(
        p.instanceDirectory,
      ) ||
      !/^\/opt\/legioncode\/[a-zA-Z0-9_./-]+\/codex$/.test(p.executable) ||
      !Number.isSafeInteger(p.expiresAt) ||
      p.expiresAt <= Date.now()
    )
      throw new CloudHarnessUnavailableError();
    await LinuxCodexPolicy.assertPlatform();
    for (const path of [
      root,
      p.workspaceRoot,
      p.instanceDirectory,
      p.executable,
      this.network,
    ])
      if ((await realpath(path)) !== path)
        throw new CloudHarnessUnavailableError();
    if (
      !(await lstat(p.workspaceRoot + "/.git")).isDirectory() ||
      (await statfs(this.network)).type !== 0x6e736673 ||
      (await lstat(this.network)).ino === (await stat("/proc/1/ns/net")).ino
    )
      throw new CloudHarnessUnavailableError();
    await p.assertExclusive();
    this.lifetime.throwIfAborted();
  }

  async assertEnforced(scope: Scope) {
    await this.preflight();
    if (
      scope.workspaceRoot !== this.placement.workspaceRoot ||
      scope.instanceDirectory !== this.placement.instanceDirectory ||
      (this.generation && this.generation !== scope.processGeneration)
    )
      throw new CloudHarnessUnavailableError();
    this.generation = scope.processGeneration;
  }

  async launch(spec: ProcessLaunch): Promise<SupervisedProcess> {
    const p = this.placement;
    if (
      this.dispatched ||
      spec.executable !== p.executable ||
      spec.cwd !== p.workspaceRoot ||
      spec.processGeneration !== this.generation ||
      spec.env.CODEX_HOME !== p.instanceDirectory ||
      spec.args[0] !== "app-server"
    )
      throw new CloudHarnessUnavailableError();
    this.dispatched = true;
    await this.preflight();
    const unit = "legion-" + spec.processGeneration + ".service";
    const remaining = p.expiresAt - Date.now();
    if (remaining < 1000) throw new CloudHarnessUnavailableError();
    const properties = [
      "RootDirectory=" + root,
      "ProtectSystem=strict",
      "PrivatePIDs=yes",
      "PrivateDevices=yes",
      "PrivateIPC=yes",
      "ProtectControlGroups=yes",
      "ProtectKernelTunables=yes",
      "ProtectKernelModules=yes",
      "ProtectKernelLogs=yes",
      "NetworkNamespacePath=" + this.network,
      "RestrictAddressFamilies=AF_INET AF_INET6",
      "NoNewPrivileges=yes",
      "CapabilityBoundingSet=",
      "RestrictSUIDSGID=yes",
      "RestrictNamespaces=yes",
      "SystemCallFilter=~@mount @privileged @raw-io",
      "User=65532",
      "Group=65532",
      "UMask=0077",
      "TasksMax=256",
      "KillMode=control-group",
      "TimeoutStopSec=2s",
      "RuntimeMaxSec=" + remaining + "ms",
      "BindPaths=" +
        spec.cwd +
        ":" +
        spec.cwd +
        ":norbind " +
        p.instanceDirectory +
        ":" +
        p.instanceDirectory +
        ":norbind",
      "BindReadOnlyPaths=" +
        spec.cwd +
        "/.git:" +
        spec.cwd +
        "/.git:norbind " +
        p.executable,
      "ReadWritePaths=" + spec.cwd + " " + p.instanceDirectory,
      "ReadOnlyPaths=" + spec.cwd + "/.git",
      "WorkingDirectory=" + spec.cwd,
    ];
    const child = this.supervisor.launch({
      executable: "/usr/bin/systemd-run",
      processGeneration: spec.processGeneration,
      cwd: "/",
      env,
      args: [
        "--pipe",
        "--wait",
        "--quiet",
        "--service-type=exec",
        "--expand-environment=no",
        "--unit=" + unit,
        ...properties.map((value) => "--property=" + value),
        "--setenv=HOME=" + p.instanceDirectory,
        "--setenv=CODEX_HOME=" + p.instanceDirectory,
        "--",
        spec.executable,
        ...spec.args,
      ],
    });
    const stop = async () => {
      const state = await control(
        "show",
        "--property=ActiveState",
        "--value",
        unit,
      );
      if (state !== "inactive") await control("stop", unit);
    };
    const cancel = () => {
      // Close the dispatch pipe even if the transient start job is still queued.
      child.stdin.destroy();
      void stop()
        .catch(async () => {
          await child.terminate({ graceMs: 0, killWaitMs: 1000 });
          await stop();
        })
        .catch(() => {
          // RuntimeMaxSec remains enforced by PID 1. No closure receipt is issued.
          this.cancelled.abort();
        });
    };
    this.lifetime.addEventListener("abort", cancel, { once: true });
    try {
      await child.ready;
      for (let retry = 0; retry < 50; retry++) {
        this.lifetime.throwIfAborted();
        const pid = Number(
          await control("show", "--property=MainPID", "--value", unit),
        );
        if (Number.isSafeInteger(pid) && pid > 1) {
          const cgroup = await readFile("/proc/" + pid + "/cgroup", "utf8");
          if (cgroup.trim() !== "0::/system.slice/" + unit)
            throw new CloudHarnessUnavailableError();
          this.lifetime.throwIfAborted();
          this.process = {
            ...child,
            nativePid: pid,
            terminate: async (options) => {
              await stop();
              return child.terminate(options);
            },
          };
          return this.process;
        }
        await delay(50);
      }
      throw new CloudHarnessUnavailableError();
    } catch {
      cancel();
      throw new CloudHarnessUnavailableError();
    }
  }

  async settleProtectedProcess(input: Settlement) {
    if (
      input.process !== this.process ||
      input.leaseId !== this.placement.leaseId ||
      input.session.processGeneration !== this.generation
    )
      return null;
    const evidenceId = await this.placement.seal(input);
    if (!evidenceId) return null;
    if (!input.process.stdin.writableEnded) input.process.stdin.end();
    const exit = await input.process.exited;
    if (exit.kind !== "exited" || exit.code !== 0 || exit.signal) return null;
    const unit = "legion-" + this.generation + ".service";
    if (
      (await control("show", "--property=ActiveState", "--value", unit)) !==
      "inactive"
    )
      return null;
    try {
      const events = await readFile(
        "/sys/fs/cgroup/system.slice/" + unit + "/cgroup.events",
        "utf8",
      );
      if (!/^populated 0$/m.test(events)) return null;
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code !== "ENOENT" ||
        (await statfs("/sys/fs/cgroup/system.slice")).type !== 0x63677270
      )
        return null;
    }
    this.lifetime.throwIfAborted();
    input.signal.throwIfAborted();
    const { session, leaseId, nativeTurnId, interrupted } = input;
    return {
      session,
      leaseId,
      nativeTurnId,
      interrupted,
      evidenceId,
      observedAt: new Date().toISOString(),
    };
  }
}
