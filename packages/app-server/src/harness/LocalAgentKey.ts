import { createHash } from "node:crypto";
import { isAbsolute, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { HarnessSelectionSchema, type HarnessSelection } from "@repo/platform-protocol";
import { RuntimeCredentialReferenceSchema, type RuntimeCredentialReference } from "@repo/shared-types";
import { z } from "zod";
import { publicZenConnection, publicZenGeneration } from "./LocalAgentZen.js";

type LocalScope = Readonly<z.infer<typeof scopeSchema>>;
export type LocalCommand = { selection: HarnessSelection; filesystemRoot: string };
export type LocalHost = {
  processGeneration: string;
  mutationsFenced: boolean;
  workspaceRoot: string;
};
export type LocalSettlement = {
  session: Pick<HarnessSelection, "runAttemptId" | "instanceId"> & {
    processGeneration: string;
    externalSessionId: string;
  };
  timeoutMs: number;
};

export type LocalAgentInput = {
  scope: LocalScope;
  policy: { id: string; revision: string };
  executable?: string;
  assertCurrent: (signal?: AbortSignal) => Promise<void>;
  assertProcess: (pid: number | null, generation: string) => Promise<void>;
  close: (generation: string, timeoutMs: number) => Promise<boolean>;
} & (
  | { reference: RuntimeCredentialReference; acquire: (signal?: AbortSignal) => Promise<string> }
  | { reference: null; modelId: HarnessSelection["modelId"]; acquire?: never }
);

const selection = HarnessSelectionSchema.unwrap().innerType();
const scopeSchema = selection.pick({
  userId: true, workspaceId: true, environmentId: true, workspaceGrantId: true,
  harness: true, instanceId: true, connectionId: true, authOwnerGeneration: true,
  runtimeVersion: true, protocolVersion: true, transport: true,
}).strip();
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const connectionConfigFingerprint = digest(JSON.stringify({
  source: "legioncode-selected-provider-config-v1", configuration: null,
}));

/** One binding per admission. Only fingerprints survive a vault borrow. */
export class LocalAgentKey {
  readonly scope: LocalScope;
  readonly policy: Readonly<LocalAgentInput["policy"]>;
  private readonly reference: RuntimeCredentialReference | null;
  private admitted?: HarnessSelection;
  private generation?: string;
  private pid?: number;
  private fingerprint?: string;
  private leased = false;

  constructor(private readonly input: LocalAgentInput) {
    this.scope = Object.freeze(scopeSchema.parse(input.scope));
    this.policy = Object.freeze({
      id: selection.shape.policyId.parse(input.policy.id),
      revision: selection.shape.policyRevision.parse(input.policy.revision),
    });
    if ([input.assertCurrent, input.assertProcess, input.close].some(fn => typeof fn !== "function"))
      throw new Error("Invalid local harness custody");
    if (input.reference === null) {
      if (this.scope.harness !== "opencode" || this.scope.connectionId !== publicZenConnection ||
          this.scope.authOwnerGeneration !== publicZenGeneration || this.policy.id !== "perm_localagentreview" ||
          input.acquire !== undefined) throw new Error("Invalid public Zen review binding");
      this.reference = null;
      return;
    }
    this.reference = Object.freeze(RuntimeCredentialReferenceSchema.parse(input.reference));
    if (this.scope.connectionId === publicZenConnection || this.scope.connectionId !== this.reference.connectionId ||
        this.scope.authOwnerGeneration !== this.reference.ownerGeneration ||
        this.reference.providerId !== (this.scope.harness === "claude" ? "anthropic" : "openai") ||
        typeof input.acquire !== "function")
      throw new Error("Invalid local harness custody");
  }

  executable(): string {
    const path = this.input.executable;
    if (!path || !isAbsolute(path) || path.includes("\0") || resolve(path) !== path)
      throw new Error("Local harness executable unavailable");
    return path;
  }

  bind(value: HarnessSelection, generation?: string): HarnessSelection {
    const current = HarnessSelectionSchema.parse(value);
    if (!isDeepStrictEqual(scopeSchema.parse(current), this.scope) ||
        (this.input.reference === null && current.modelId !== this.input.modelId) ||
        current.billingSource !== (this.reference ? "api_key" : "external") || current.policyId !== this.policy.id ||
        current.policyRevision !== this.policy.revision ||
        (this.admitted && !isDeepStrictEqual(this.admitted, current)) ||
        (generation !== undefined && (!z.string().uuid().safeParse(generation).success ||
          (this.generation && generation !== this.generation))))
      throw new Error("Local agent selection changed");
    this.admitted ??= current;
    this.generation ??= generation;
    return current;
  }

  async current(signal?: AbortSignal): Promise<void> {
    try {
      signal?.throwIfAborted();
      await this.input.assertCurrent(signal);
      signal?.throwIfAborted();
    } catch {
      throw new Error("Local credential unavailable");
    }
  }

  async borrow(signal?: AbortSignal): Promise<string> {
    try {
      await this.current(signal);
      if (!this.input.acquire) throw new Error("No key for public Zen");
      const value = await this.input.acquire(signal);
      if (typeof value !== "string" || !value || value.length > 65536 || /[\s\0{}[\]"]/u.test(value))
        throw new Error();
      const hash = digest(value);
      await this.current(signal);
      if (this.fingerprint && this.fingerprint !== hash) throw new Error();
      this.fingerprint = hash;
      return value;
    } catch {
      throw new Error("Local key unavailable");
    }
  }

  async hash(signal: AbortSignal): Promise<string> {
    return digest(await this.borrow(signal));
  }

  async protect(host: LocalHost, pid: number | null, signal?: AbortSignal): Promise<void> {
    if (host.processGeneration !== this.generation || host.mutationsFenced ||
        (pid !== null && (!Number.isSafeInteger(pid) || pid <= 0)) ||
        (this.pid !== undefined && pid !== this.pid))
      throw new Error("Unexpected local process");
    await this.input.assertProcess(pid, host.processGeneration);
    await this.current(signal);
    if (host.mutationsFenced) throw new Error("Local process fenced");
    if (pid !== null) this.pid = pid;
  }

  readonly acquireSelectedApiKey = async ({ command, processGeneration, signal }: {
    command: LocalCommand;
    processGeneration: string;
    signal: AbortSignal;
  }) => {
    this.bind(command.selection, processGeneration);
    if (!this.reference || !this.generation || this.leased) throw new Error("Local key lease unavailable");
    this.leased = true;
    let sent = false;
    return {
      reference: this.reference,
      keyMaterialSha256: await this.hash(signal),
      connectionConfigFingerprint,
      // CORE aborts the opening controller on fenceConnection, including after launch.
      revocationSignal: signal,
      assertCurrent: async (effect: AbortSignal) => {
        const active = AbortSignal.any([signal, effect]);
        await this.current(active);
        return () => !active.aborted;
      },
      withKey: async (dispatch: (apiKey: string) => Promise<void>) => {
        if (!this.pid || sent) throw new Error("Local key delivery unavailable");
        sent = true;
        const value = await this.borrow(signal);
        signal.throwIfAborted();
        await dispatch(value);
      },
    };
  };

  // The native drivers independently gate publication on their ordered observation drains.
  readonly proveQuiescence = async ({ session, timeoutMs }: LocalSettlement) => {
    if (!this.generation || session.processGeneration !== this.generation ||
        session.runAttemptId !== this.admitted?.runAttemptId || session.instanceId !== this.scope.instanceId ||
        !session.externalSessionId.trim() || !Number.isSafeInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 60000)
      throw new Error("Invalid local settlement request");
    if (!timeoutMs || await this.input.close(this.generation, timeoutMs) !== true)
      return { status: "unknown", session, reason: "timeout" } as const;
    return {
      status: "quiescent", session, scope: "process_tree_and_background_work",
      observedAt: new Date().toISOString(), evidenceId: this.generation, observationIntegrity: "complete",
    } as const;
  };
}
