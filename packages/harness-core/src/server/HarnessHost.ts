import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { HarnessSessionSchema, type HarnessSession } from "@repo/worker-protocol";
import { HarnessHostError } from "./errors.js";
import type {
  ProcessLaunch,
  ProcessGroupSettlement,
  SupervisedProcess,
} from "./ProcessSupervisor.js";
import {
  createInstanceEnvironment,
  resolveInstanceDirectory,
  resolveWorkspaceDirectory,
} from "./InstanceEnvironment.js";

interface ProtectedProcessScope {
  readonly session: HarnessSession;
  readonly leaseId: string;
  readonly nativeTurnId: string;
  /** Status of the committed native terminal, independent of Stop acceptance. */
  readonly interrupted: boolean;
}

interface ProtectedProcessClosure extends ProtectedProcessScope {
  readonly evidenceId: string;
  readonly observedAt: string;
}

/** Join the original owner's closure job while background work drains. The
 * owner verifies the request against its retained launch and session binding.
 * A receipt requires a native producer seal before disconnection and closure
 * of all mutating scope. The owner retains the checkout lease and readable
 * output. Return null when that evidence cannot be established. An observation
 * timeout cannot redispatch shutdown. Group absence and forced exit are insufficient. */
type SettleProtectedProcess = (
  input: ProtectedProcessScope & {
    readonly process: SupervisedProcess;
    /** Latches accepted Stop for this owner, including after the foreground Turn ends. */
    readonly stopSignal: AbortSignal;
    readonly signal: AbortSignal;
  },
) => Promise<ProtectedProcessClosure | null>;

/** The composition root supplies a real OS launch boundary; there is no unrestricted default. */
export interface HarnessLaunchPolicy {
  /** Must prove the granted filesystem/shell/Git and descendant boundary, including denial of privileged control-plane sockets. UID alone is insufficient. */
  assertEnforced(input: {
    readonly workspaceRoot: string;
    readonly instanceDirectory: string;
    readonly journalDirectory: string;
    readonly processGeneration: string;
  }): Promise<void>;
  launch(request: ProcessLaunch): Promise<SupervisedProcess>;
  readonly settleProtectedProcess?: SettleProtectedProcess;
}

interface HarnessProcessRequest {
  readonly executable: string;
  readonly args: readonly string[];
  /** Omit host-only values from the subprocess environment. */
  readonly omitEnvironment?: readonly string[];
}

/** Host-local paths and process services. Never serialized into product events or client metadata. */
export interface HarnessHost {
  readonly workspaceRoot: string;
  readonly instanceDirectory: string;
  /** Host-owned delivery files, excluded from provider write grants and snapshots. */
  readonly journalDirectory: string;
  /** Fresh UUID per supervised host; runtime persists this learned identity before execute. */
  readonly processGeneration: string;
  readonly environment: Readonly<Record<string, string>>;
  /** The original owner's synchronous mutation fence leaves observation and Stop available. */
  readonly mutationsFenced: boolean;
  launch(request: HarnessProcessRequest): Promise<SupervisedProcess>;
  fence(): void;
  readonly settleProtectedProcess?: SettleProtectedProcess;
  terminateProcesses(input: {
    readonly graceMs: number;
    readonly killWaitMs: number;
  }): Promise<readonly ProcessGroupSettlement[]>;
}

export async function createHarnessHost(input: {
  readonly workspaceRoot: string;
  readonly instanceDirectory: string;
  readonly journalDirectory: string;
  readonly inheritedEnvironment: Readonly<Record<string, string | undefined>>;
  readonly selectedEnvironment: Readonly<Record<string, string>>;
  readonly launchPolicy: HarnessLaunchPolicy;
}): Promise<HarnessHost> {
  const processGeneration = randomUUID();
  const launchPolicy = input.launchPolicy;
  const settleProtectedProcess =
    launchPolicy.settleProtectedProcess?.bind(launchPolicy);
  const workspaceRoot = await resolveWorkspaceDirectory(
    input.workspaceRoot,
    input.workspaceRoot,
  );
  const instanceDirectory = await resolveInstanceDirectory(
    workspaceRoot,
    input.instanceDirectory,
  );
  const journalDirectory = await resolveInstanceDirectory(
    workspaceRoot,
    input.journalDirectory,
  );
  // A provider-config grant must never include the delivery journal, or vice versa.
  await resolveInstanceDirectory(instanceDirectory, journalDirectory);
  await launchPolicy.assertEnforced({
    workspaceRoot,
    instanceDirectory,
    journalDirectory,
    processGeneration,
  });
  const environment = createInstanceEnvironment(
    input.inheritedEnvironment,
    input.selectedEnvironment,
  );
  const children = new Set<SupervisedProcess>();
  const activeStops = new WeakMap<
    SupervisedProcess,
    Promise<ProcessGroupSettlement>
  >();
  const lateStops = new WeakMap<
    SupervisedProcess,
    Promise<ProcessGroupSettlement>
  >();
  const launches = new Set<Promise<SupervisedProcess>>();
  let protectedSettlement: {
    readonly request: Parameters<SettleProtectedProcess>[0];
    readonly result: ReturnType<SettleProtectedProcess>;
  } | undefined;
  let fenced = false;
  let launchOutcomeUnknown = false;
  const inspectionFailed = (): ProcessGroupSettlement => ({
    kind: "unknown",
    processGeneration,
    reason: "inspection_failed",
  });
  const terminateChild = (
    child: SupervisedProcess,
    options: Parameters<SupervisedProcess["terminate"]>[0],
  ): Promise<ProcessGroupSettlement> => {
    const existing = activeStops.get(child);
    if (existing) return existing;
    const stopping = Promise.resolve().then(async () => {
      try {
        if (child.processGeneration !== processGeneration)
          return inspectionFailed();
        const receipt = await child.terminate(options);
        return receipt.processGeneration === processGeneration &&
          (receipt.kind === "process_group_quiesced" ||
            receipt.kind === "unknown")
          ? receipt
          : inspectionFailed();
      } catch {
        return inspectionFailed();
      }
    });
    activeStops.set(child, stopping);
    void stopping.then(() => activeStops.delete(child));
    return stopping;
  };
  const terminate = async (options: {
    readonly graceMs: number;
    readonly killWaitMs: number;
  }) => {
    if (
      [options.graceMs, options.killWaitMs].some(
        (value) => !Number.isSafeInteger(value) || value < 0 || value > 60_000,
      )
    )
      throw new HarnessHostError("invalid_launch");
    fenced = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Start cleanup immediately, even when another launch is stuck at its policy boundary.
    const knownChildren = new Set(children);
    const stopping = [...knownChildren].map((child) =>
      terminateChild(child, options),
    );
    const cleanup = (async () => {
      await Promise.allSettled([...launches]);
      const lateChildren = [...children].filter(
        (child) => !knownChildren.has(child),
      );
      const results = await Promise.all([
        ...stopping,
        ...lateChildren.map(
          (child) => lateStops.get(child) ?? terminateChild(child, options),
        ),
      ]);
      if (launchOutcomeUnknown) results.push(inspectionFailed());
      return results;
    })();
    try {
      return await Promise.race([
        cleanup,
        new Promise<readonly ProcessGroupSettlement[]>((resolve) => {
          timer = setTimeout(
            () =>
              resolve([
                {
                  kind: "unknown",
                  processGeneration,
                  reason: "timeout",
                },
              ]),
            options.graceMs + options.killWaitMs + 50,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  return Object.freeze({
    workspaceRoot,
    instanceDirectory,
    journalDirectory,
    processGeneration,
    environment,
    get mutationsFenced() {
      return fenced;
    },
    launch: (request: HarnessProcessRequest) => {
      if (fenced || protectedSettlement)
        return Promise.reject(new HarnessHostError("stale_session"));
      const launchRequest = {
        executable: request.executable,
        args: [...request.args],
      };
      const omitted = request.omitEnvironment;
      const env = omitted?.length
        ? Object.freeze(
            Object.fromEntries(
              Object.entries(environment).filter(
                ([name]) => !omitted.includes(name),
              ),
            ),
          )
        : environment;
      const pending = (async () => {
        const cwd = await resolveWorkspaceDirectory(
          workspaceRoot,
          workspaceRoot,
        );
        if (fenced || cwd !== workspaceRoot)
          throw new HarnessHostError("invalid_launch");
        await launchPolicy.assertEnforced({
          workspaceRoot,
          instanceDirectory,
          journalDirectory,
          processGeneration,
        });
        if (fenced) throw new HarnessHostError("stale_session");
        let child: SupervisedProcess;
        try {
          child = await launchPolicy.launch({
            ...launchRequest,
            cwd,
            env,
            processGeneration,
          });
          // A malformed or foreign receipt cannot authorize Stop. The
          // original policy owner must reconcile the dispatched launch.
          if (child.processGeneration !== processGeneration)
            throw new HarnessHostError("invalid_launch");
        } catch {
          // A launch policy can lose its receipt after an external process starts.
          launchOutcomeUnknown = true;
          fenced = true;
          throw new HarnessHostError("invalid_launch");
        }
        children.add(child);
        if (fenced) {
          const stopping = terminateChild(child, {
            graceMs: 100,
            killWaitMs: 1000,
          });
          lateStops.set(child, stopping);
          await stopping;
          throw new HarnessHostError("stale_session");
        }
        return child;
      })();
      launches.add(pending);
      void pending
        .finally(() => launches.delete(pending))
        .catch(() => undefined);
      return pending;
    },
    fence: () => {
      fenced = true;
    },
    ...(settleProtectedProcess && {
      settleProtectedProcess: (request: Parameters<SettleProtectedProcess>[0]) => {
        request.signal.throwIfAborted();
        if (
          !children.has(request.process) ||
          request.process.processGeneration !== processGeneration ||
          request.session.processGeneration !== processGeneration
        )
          throw new HarnessHostError("stale_session");
        const captured = { ...request, session: HarnessSessionSchema.parse(request.session) };
        if (protectedSettlement) {
          const previous = protectedSettlement.request;
          if (
            previous.process !== captured.process ||
            previous.signal !== captured.signal ||
            previous.stopSignal !== captured.stopSignal ||
            previous.leaseId !== captured.leaseId ||
            previous.nativeTurnId !== captured.nativeTurnId ||
            previous.interrupted !== captured.interrupted ||
            !isDeepStrictEqual(previous.session, captured.session)
          )
            throw new HarnessHostError("stale_session");
          return protectedSettlement.result;
        }
        // Close the launch gate before the policy measures the scope. Existing
        // observation and Stop still belong to the original process owner.
        if (launches.size || launchOutcomeUnknown) return Promise.resolve(null);
        const result = Promise.resolve().then(() => {
          captured.signal.throwIfAborted();
          return settleProtectedProcess(captured);
        });
        protectedSettlement = { request: captured, result };
        return result;
      },
    }),
    terminateProcesses: terminate,
  });
}
