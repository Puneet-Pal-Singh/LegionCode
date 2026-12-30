import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import {
  HarnessHostError,
  ProcessSupervisor,
  type HarnessLaunchPolicy,
  type SupervisedProcess,
} from "@repo/harness-core/server";
import { observeCodex } from "./LocalSingleProcessCodex.js";
import { openProviderEgress } from "./LocalSingleProcessEgress.js";
import {
  bindScope,
  launchEnvironment,
  pinLaunch,
  requireLaunch,
  sandbox,
  sandboxArguments,
  type LocalScope,
} from "./LocalSingleProcessPolicy.js";

async function bounded(job: Promise<boolean>, timeoutMs: number) {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      job,
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
      }),
    ]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// A successful spawn is only sandbox-exec readiness. Before releasing a
// credential, verify the native image and the detached process group too.
async function assertImage(child: SupervisedProcess, path: string) {
  await child.ready;
  const pid = child.nativePid;
  requireLaunch(pid && child.child?.pid === pid);
  const { stdout } = await promisify(execFile)(
    "/bin/ps",
    ["-ww", "-p", String(pid), "-o", "pgid=", "-o", "comm="],
    { env: { LC_ALL: "C" }, timeout: 1500, maxBuffer: 8192 },
  );
  const match = /^\s*(\d+)\s+(.+)\n?$/.exec(stdout);
  requireLaunch(
    match &&
      Number(match[1]) === pid &&
      match[2] === path &&
      child.child.exitCode === null &&
      child.child.signalCode === null,
  );
}

async function ended(child: SupervisedProcess, clean: boolean) {
  const exit = await child.exited;
  if (
    exit.kind !== "exited" ||
    !child.nativePid ||
    (clean && (exit.code !== 0 || exit.signal !== null))
  )
    return false;
  const output = await child.awaitOutputClosure?.({ timeoutMs: 60000 });
  if (
    output?.kind !== "natural_eof" ||
    output.processGeneration !== child.processGeneration
  )
    return false;
  // Never dispatch termination as a way to produce clean native evidence.
  try {
    process.kill(-child.nativePid, 0);
    return false;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "ESRCH";
  }
}

export async function createLocalSingleProcessHost(input: LocalScope) {
  const scope = await bindScope({ ...input });
  const supervisor = new ProcessSupervisor(1);
  let generation: string | undefined;
  let launching = false;
  let fenced = false;
  let probe: SupervisedProcess | undefined;
  let child: SupervisedProcess | undefined;
  let binary: Awaited<ReturnType<typeof pinLaunch>> | undefined;
  let codex: ReturnType<typeof observeCodex> | undefined;
  let egress: Awaited<ReturnType<typeof openProviderEgress>> | undefined;
  let closing: Promise<boolean> | undefined;
  let forced = false;

  const assertProcess = async (pid: number | null, expected: string) => {
    requireLaunch(!forced && !fenced && generation && expected === generation);
    await scope.check();
    if (pid === null) {
      requireLaunch(
        scope.harness === "opencode" &&
          !child &&
          !probe &&
          !launching &&
          !fenced,
      );
      return;
    }
    requireLaunch(child && binary && pid === child.nativePid);
    await binary.assertCurrent();
    await assertImage(child, binary.path);
    requireLaunch(!forced && !fenced);
  };

  const launchPolicy: HarnessLaunchPolicy = {
    async assertEnforced(boundary) {
      await scope.check();
      requireLaunch(
        !fenced &&
          !child &&
          !launching &&
          boundary.workspaceRoot === scope.workspaceRoot &&
          boundary.instanceDirectory === scope.instanceDirectory &&
          boundary.journalDirectory === scope.journalDirectory &&
          boundary.processGeneration &&
          (!generation || generation === boundary.processGeneration),
      );
      generation = boundary.processGeneration;
    },
    async launch(request) {
      requireLaunch(
        !fenced &&
          !child &&
          !launching &&
          generation &&
          generation === request.processGeneration &&
          request.cwd === scope.workspaceRoot &&
          request.uid === undefined &&
          request.gid === undefined,
      );
      launching = true;
      try {
        const spec = {
          ...request,
          args: [...request.args],
          env: { ...request.env },
        };
        const probing = scope.harness === "opencode" && !probe;
        if (probe) {
          requireLaunch(await bounded(ended(probe, true), 5000));
          const group = await probe.terminate({ graceMs: 0, killWaitMs: 0 });
          requireLaunch(
            group.kind === "process_group_quiesced" &&
              group.verification === "group_absent" &&
              group.processGeneration === generation,
          );
        }
        const env = await launchEnvironment(scope, spec, probing);
        binary ??= await pinLaunch(scope, spec.executable);
        requireLaunch(!probe || binary.path === spec.executable);
        if (!probing) egress = await openProviderEgress(scope.harness);
        await scope.check();
        await binary.assertCurrent();
        requireLaunch(!fenced);
        const native = supervisor.launch({
          executable: sandbox,
          cwd: scope.workspaceRoot,
          processGeneration: generation,
          args: [
            ...sandboxArguments(scope, binary.path, egress?.port),
            ...spec.args,
          ],
          env: egress
            ? { ...env, HTTPS_PROXY: egress.url, https_proxy: egress.url }
            : env,
        });
        if (probing) {
          probe = native;
          return native;
        }
        native.stdin.on("error", () => {
          forced = true;
        });
        void native.exited.then(() => egress?.close());
        if (scope.harness === "codex") codex = observeCodex(native);
        child = Object.freeze({
          ...native,
          stdout: codex?.stdout ?? native.stdout,
          terminate(options: Parameters<SupervisedProcess["terminate"]>[0]) {
            forced = true;
            return native.terminate(options);
          },
        });
        return child;
      } catch {
        fenced = true;
        await egress?.close();
        throw new HarnessHostError("invalid_launch");
      } finally {
        launching = false;
      }
    },
    ...(scope.harness === "codex" && {
      settleProtectedProcess: async (
        request: Parameters<
          NonNullable<HarnessLaunchPolicy["settleProtectedProcess"]>
        >[0],
      ) => {
        const { session, leaseId, nativeTurnId, interrupted, signal } = request;
        if (
          fenced ||
          forced ||
          !child ||
          !codex ||
          child !== request.process ||
          session.processGeneration !== generation ||
          !leaseId ||
          !nativeTurnId ||
          signal.aborted
        )
          return null;
        fenced = true;
        const owner = child;
        const observer = codex;
        closing = (async () => {
          if (
            !(await observer.seal(
              session.externalSessionId,
              nativeTurnId,
              interrupted,
              signal,
              request.stopSignal,
            ))
          )
            return false;
          return (
            (await ended(owner, true)) &&
            (await egress?.close()) === true &&
            observer.complete() &&
            !forced &&
            !signal.aborted
          );
        })();
        if (!(await closing)) return null;
        return {
          session,
          leaseId,
          nativeTurnId,
          interrupted,
          evidenceId: randomUUID(),
          observedAt: new Date().toISOString(),
        };
      },
    }),
  };

  async function close(expected: string, timeoutMs: number): Promise<boolean> {
    if (
      !generation ||
      generation !== expected ||
      !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 0 ||
      timeoutMs > 60000
    )
      return false;
    fenced = true;
    if (!child || launching) return false;
    const owner = child;
    closing ??= (async () => {
      if (owner.stdin.writable) owner.stdin.end();
      return (
        (await ended(owner, scope.harness !== "claude")) &&
        (await egress?.close()) === true &&
        (scope.harness === "claude" || !forced)
      );
    })();
    return bounded(closing, timeoutMs);
  }
  return { launchPolicy, assertProcess, close };
}
