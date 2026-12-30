import {
  HarnessConnectionsListRequestSchema, HarnessConnectionsListResponseSchema,
  type HarnessConnectionsListRequest, type HarnessConnectionsListResponse,
  HarnessModelsResponseSchema, HarnessSelectionResponseSchema, HarnessSetupResponseSchema,
  HarnessStatusResponseSchema, HarnessSelectionReadRequestSchema, HarnessSelectRequestSchema, WorkspaceIdSchema,
  type HarnessInstanceStatus, type HarnessNextSelection, type HarnessModelsRequest, type HarnessModelsResponse,
  type HarnessSelectRequest, type HarnessSelectionReadRequest, type HarnessSelectionResponse,
  type HarnessSetupRequest, type HarnessSetupResponse, type HarnessStatusRequest, type HarnessStatusResponse,
} from "@repo/platform-protocol";
import type { HarnessOperations } from "@legioncode/app-server/server";
import { LocalHarnessControlPlaneError, type LocalHarnessControlPlanePort } from "@repo/event-store";
import { LocalPersistenceError } from "@repo/event-store/errors";
import { publicZenConnection } from "./LocalAgentZen.js";
import { AppServerOperationError } from "../server.js";
import type { LocalWorkspaceService } from "../local-workspace.js";
import type { LocalThreadService } from "../local-threads.js";

export type { LocalHarnessControlPlanePort } from "@repo/event-store";

export interface LocalHarnessConnectionInventory {
  listConnections(params: HarnessConnectionsListRequest): Promise<HarnessConnectionsListResponse>;
}

type DiscoveryServices = {
  models?: HarnessOperations["models"];
  status?(params: HarnessStatusRequest, configured: readonly HarnessInstanceStatus[]): Promise<HarnessStatusResponse>;
};

/** Accountless local operations over existing grants, configured instances and the
 * canonical selection store. No provider launch, credential read or alternate store.
 */
export class LocalHarnessOperations implements HarnessOperations {
  private readonly selectionQueues = new Map<string, Promise<void>>();
  private modelsReader: HarnessOperations["models"] | undefined;
  private statusReader: DiscoveryServices["status"] | undefined;
  private discoveryBound = false;

  constructor(private readonly options: {
    readonly environmentId: string;
    readonly connectionInventory?: LocalHarnessConnectionInventory;
    readonly workspaceService: LocalWorkspaceService;
    readonly threadService: LocalThreadService;
    readonly controlPlane: LocalHarnessControlPlanePort;
  }) {}

  async listConnections(params: HarnessConnectionsListRequest): Promise<HarnessConnectionsListResponse> {
    const captured = Object.freeze(HarnessConnectionsListRequestSchema.parse(params));
    if (captured.environmentId !== this.options.environmentId) {
      throw new AppServerOperationError(403, "unauthorized", "Connection inventory requires this Local environment");
    }
    if (!captured.workspaceId) {
      throw new AppServerOperationError(400, "invalid_request", "Local connection inventory requires a granted workspace");
    }
    const unavailable = (reason = "Saved Local connection metadata is unavailable") => HarnessConnectionsListResponseSchema.parse({
      environmentId: captured.environmentId, workspaceId: captured.workspaceId, harness: captured.harness ?? null,
      connections: [], availability: "unavailable",
      reason, observedAt: new Date().toISOString(),
    });
    if (!this.options.connectionInventory || captured.providerId !== undefined ||
        (captured.harness !== "codex" && captured.harness !== "claude" && captured.harness !== "opencode"))
      return unavailable();
    const provider = captured.harness === "claude" ? "anthropic" : "openai";
    const workspaceId = WorkspaceIdSchema.safeParse(captured.workspaceId);
    if (!workspaceId.success) throw new AppServerOperationError(403, "unauthorized", "Invalid local workspace");
    const binding = await this.options.workspaceService.bindForFilesystem(workspaceId.data);
    try {
      binding.assertCurrent();
      const result = HarnessConnectionsListResponseSchema.parse(await this.options.connectionInventory.listConnections(captured));
      binding.assertCurrent();
      if (result.environmentId !== captured.environmentId || result.workspaceId !== captured.workspaceId ||
          result.harness !== captured.harness || result.connections.some((entry) => entry.providerId !== provider)) return unavailable();
      return result;
    } catch {
      return unavailable();
    } finally {
      await binding.close();
    }
  }

  /** Trusted discovery only. Bootstrap cannot replace the canonical setup,
   * instance identities, selection CAS or command-receipt authority.
   */
  bindServices(services: DiscoveryServices): void {
    if (this.discoveryBound) throw new Error("Local harness discovery services are already bound");
    this.modelsReader = services.models?.bind(services);
    this.statusReader = services.status?.bind(services);
    this.discoveryBound = true;
  }

  async setup(params: HarnessSetupRequest): Promise<HarnessSetupResponse> {
    await this.authorizeScope(params);
    if (params.connectionId === publicZenConnection && params.harness !== "opencode")
      throw new AppServerOperationError(400, "invalid_request", "Public Zen requires OpenCode");
    // The same-writer setup owner issues a persisted identity on initial creation,
    // deduplicates the scoped command, and rejects unknown reconnect IDs. Never
    // manufacture a replacement identity in the service or live registry.
    const result = HarnessSetupResponseSchema.parse(await this.controlPlaneOperation(() => this.options.controlPlane.setup(params)));
    if (result.instance.environmentId !== params.environmentId || result.instance.workspaceId !== params.workspaceId ||
        result.instance.harness !== params.harness || result.instance.connectionId !== params.connectionId ||
        (params.instanceId !== undefined && result.instance.instanceId !== params.instanceId)) {
      throw new AppServerOperationError(503, "server_unavailable", "Local setup receipt does not match the requested connection or instance");
    }
    this.assertStoredUnavailable([result.instance]);
    await this.authorizeScope(params);
    return result;
  }

  async status(params: HarnessStatusRequest): Promise<HarnessStatusResponse> {
    await this.authorizeScope(params, "read");
    const stored = await this.readStoredStatus(params);
    if (!this.statusReader) {
      await this.authorizeScope(params, "read");
      return stored;
    }
    const observed = HarnessStatusResponseSchema.parse(await this.statusReader(params, structuredClone(stored.instances)));
    const seen = new Set<string>();
    for (const instance of observed.instances) {
      const known = stored.instances.find((candidate) => this.sameInstance(candidate, instance));
      if (!known || seen.has(instance.instanceId) ||
          (instance.state === "ready" && (!instance.runtimeVersion || !instance.protocolVersion))) {
        throw new AppServerOperationError(503, "server_unavailable", "Local health does not match a durable configured instance");
      }
      seen.add(instance.instanceId);
    }
    const result = { instances: stored.instances.map((instance) =>
      observed.instances.find((candidate) => this.sameInstance(instance, candidate)) ?? instance) };
    await this.authorizeScope(params, "read");
    return result;
  }

  async models(params: HarnessModelsRequest): Promise<HarnessModelsResponse> {
    await this.authorizeScope(params);
    const instance = await this.requireInstance(params);
    return this.readCatalog(params, instance);
  }

  /** Re-observe the saved instance under the selection lock. Discovery can veto
   * a new opening, never authorize one in place of the driver's account proof. */
  async requireCodexEligibility(workspaceId: string, selection: HarnessNextSelection,
    pin: { readonly version: string; readonly schemaSha256: string }): Promise<void> {
    const scope = { environmentId: this.options.environmentId, workspaceId };
    const { instanceId, connectionId, modelId } = selection;
    await this.authorizeScope(scope);
    const { instances } = await this.status(scope);
    const instance = instances.find((entry) => entry.instanceId === instanceId);
    if (!instance || instance.harness !== "codex" || instance.connectionId !== connectionId ||
        instance.state === "reauthentication_required") {
      throw new AppServerOperationError(409, "conflict", "Reconnect the selected local Codex account",
        "LOCAL_CODEX_ACCOUNT_CHANGED", false);
    }
    if (instance.state !== "ready" || !instance.capabilities.approvals ||
        instance.runtimeVersion !== pin.version || instance.protocolVersion !== pin.schemaSha256) {
      throw new AppServerOperationError(503, "server_unavailable",
        "Protected local Codex execution and account binding could not be verified",
        "local_harness_execution_unavailable", false);
    }
    const catalog = await this.readCatalog({ ...scope, instanceId, connectionId }, instance);
    if (catalog.availability !== "available") {
      throw new AppServerOperationError(503, "server_unavailable", "The selected Codex model catalog is unavailable",
        "LOCAL_CODEX_CATALOG_UNAVAILABLE", false);
    }
    if (catalog.models.filter((model) => model.id === modelId).length !== 1) {
      throw new AppServerOperationError(409, "conflict", "Select an available model for this Codex account",
        "LOCAL_CODEX_MODEL_CHANGED", false);
    }
  }

  private async readCatalog(params: HarnessModelsRequest, instance: HarnessInstanceStatus): Promise<HarnessModelsResponse> {
    if (!this.modelsReader) return HarnessModelsResponseSchema.parse({
      ...params, models: [], availability: "unavailable",
      reason: instance.reason ?? "A supported local harness model catalog is not connected", observedAt: new Date().toISOString(),
    });
    const result = HarnessModelsResponseSchema.parse(await this.modelsReader({ ...params }));
    if (result.environmentId !== params.environmentId || result.workspaceId !== params.workspaceId ||
        result.instanceId !== params.instanceId || result.connectionId !== params.connectionId) {
      throw new AppServerOperationError(503, "server_unavailable", "Local model catalog returned a different connection");
    }
    await this.authorizeScope(params);
    return result;
  }

  async readSelection(params: HarnessSelectionReadRequest): Promise<HarnessSelectionResponse> {
    await this.authorizeThread(params, "read");
    const result = await this.controlPlaneOperation(() => this.options.controlPlane.readSelection(params));
    await this.authorizeThread(params, "read");
    return this.validateSelectionResponse(params, result);
  }

  async select(params: HarnessSelectRequest): Promise<HarnessSelectionResponse> {
    const captured = HarnessSelectRequestSchema.parse(params);
    return this.serializeSelection(captured, () => this.selectWithin(captured));
  }

  /** Freeze admission intent while local selection commands are excluded. The
   * process owns the exclusive SQLite writer; the store still owns durable CAS
   * and receipts. A picker change can only affect a later admitted attempt.
   */
  withSelection<T>(params: HarnessSelectionReadRequest,
    admit: (saved: HarnessSelectionResponse, published: () => void) => Promise<T>): Promise<T> {
    const captured = HarnessSelectionReadRequestSchema.parse(params);
    let release!: () => void;
    const publication = new Promise<void>((resolve) => { release = resolve; });
    let resolveResult!: (value: T | PromiseLike<T>) => void;
    let rejectResult!: (reason: unknown) => void;
    const result = new Promise<T>((resolve, reject) => { resolveResult = resolve; rejectResult = reject; });
    void this.serializeSelection(captured, async () => {
      try {
        const saved = await this.readSelection(captured);
        void Promise.resolve().then(() => admit(saved, release)).then(resolveResult, rejectResult).finally(release);
        await publication;
      } catch (error) { rejectResult(error); release(); }
    });
    return result;
  }

  private serializeSelection<T>(scope: HarnessSelectionReadRequest, operation: () => Promise<T>): Promise<T> {
    const key = JSON.stringify([scope.environmentId, scope.workspaceId, scope.sessionId, scope.threadId]);
    const result = (this.selectionQueues.get(key) ?? Promise.resolve()).then(operation);
    const tail = result.then(() => undefined, () => undefined);
    this.selectionQueues.set(key, tail);
    void tail.then(() => {
      if (this.selectionQueues.get(key) === tail) this.selectionQueues.delete(key);
    });
    return result;
  }

  private async selectWithin(params: HarnessSelectRequest): Promise<HarnessSelectionResponse> {
    await this.authorizeThread(params);
    // The same writer owns command dedupe, revision CAS and configured-instance
    // eligibility together with grant/Thread checks. Do not put health/catalog
    // reads or a competing instance check in front of its durable receipt.
    const result = await this.controlPlaneOperation(() => this.options.controlPlane.select(params));
    await this.authorizeThread(params);
    return this.validateSelectionResponse(params, result);
  }

  private async authorizeScope(params: HarnessStatusRequest, access: "read" | "execution" = "execution"): Promise<void> {
    if (params.environmentId !== this.options.environmentId) {
      throw new AppServerOperationError(403, "unauthorized", "This harness operation belongs to a different environment");
    }
    const workspaceId = WorkspaceIdSchema.safeParse(params.workspaceId);
    if (!workspaceId.success) {
      throw new AppServerOperationError(403, "unauthorized", "The local harness workspace is not granted");
    }
    try {
      // Selection and status reads also belong to filesystem-only projects.
      // Setup, model operations and selection mutations retain the Git gate.
      if (access === "read") {
        const binding = await this.options.workspaceService.bindForFilesystem(workspaceId.data);
        try { binding.assertCurrent(); }
        finally { await binding.close(); }
      } else {
        await this.options.workspaceService.requireExecutionGrant(workspaceId.data);
      }
    } catch (error) {
      if (error instanceof LocalPersistenceError || error instanceof AppServerOperationError) throw error;
      throw new AppServerOperationError(403, "unauthorized", "The local harness workspace is not granted");
    }
  }

  private async authorizeThread(params: HarnessSelectionReadRequest, access: "read" | "execution" = "execution"): Promise<void> {
    await this.authorizeScope(params, access);
    const thread = await this.options.threadService.get(params.threadId);
    // A local Thread is the local conversation authority; no hosted Session is created.
    if (thread.status !== "active" || thread.workspaceId !== params.workspaceId || params.sessionId !== thread.id) {
      throw new AppServerOperationError(403, "unauthorized", "The local harness conversation does not match the grant");
    }
  }

  private async requireInstance(params: HarnessModelsRequest): Promise<HarnessInstanceStatus> {
    const statuses = await this.status({ environmentId: params.environmentId, workspaceId: params.workspaceId });
    const instance = statuses.instances.find((candidate) =>
      candidate.environmentId === params.environmentId && candidate.workspaceId === params.workspaceId &&
      candidate.instanceId === params.instanceId && candidate.connectionId === params.connectionId);
    if (!instance) throw new AppServerOperationError(404, "not_found", "Local harness instance or connection was not configured");
    return instance;
  }

  private async readStoredStatus(params: HarnessStatusRequest): Promise<HarnessStatusResponse> {
    const result = HarnessStatusResponseSchema.parse(await this.controlPlaneOperation(() => this.options.controlPlane.status({
      environmentId: params.environmentId, workspaceId: params.workspaceId,
    })));
    if (result.instances.some((instance) => instance.environmentId !== params.environmentId || instance.workspaceId !== params.workspaceId)) {
      throw new AppServerOperationError(503, "server_unavailable", "Local instance metadata returned a different workspace");
    }
    this.assertStoredUnavailable(result.instances);
    return result;
  }

  private assertStoredUnavailable(instances: readonly HarnessInstanceStatus[]): void {
    if (instances.some((instance) => instance.state === "ready" || instance.usage !== null ||
        Object.values(instance.capabilities).some(Boolean))) {
      throw new AppServerOperationError(503, "server_unavailable", "Stored local configuration cannot attest runtime readiness or capabilities");
    }
  }

  private sameInstance(left: HarnessInstanceStatus, right: HarnessInstanceStatus): boolean {
    return left.environmentId === right.environmentId && left.workspaceId === right.workspaceId &&
      left.instanceId === right.instanceId && left.connectionId === right.connectionId && left.harness === right.harness;
  }

  private async controlPlaneOperation<T>(operation: () => Promise<T>): Promise<T> {
    try { return await operation(); }
    catch (error) {
      if (error instanceof LocalHarnessControlPlaneError) {
        if (error.code === "not_found") {
          throw new AppServerOperationError(404, "not_found", "The local harness scope or configured reference is unavailable");
        }
        throw new AppServerOperationError(409, "invalid_request", "The local harness command conflicts with canonical configuration or selection revision");
      }
      throw error;
    }
  }

  private validateSelectionResponse(params: HarnessSelectionReadRequest, input: HarnessSelectionResponse): HarnessSelectionResponse {
    const result = HarnessSelectionResponseSchema.parse(input);
    if (result.environmentId !== params.environmentId || result.workspaceId !== params.workspaceId ||
        result.threadId !== params.threadId || result.sessionId !== params.sessionId) {
      throw new AppServerOperationError(503, "server_unavailable", "Local selection persistence returned a different conversation");
    }
    return result;
  }
}
