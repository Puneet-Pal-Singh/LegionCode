import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { request as httpRequest } from "node:http";
import { lstat, mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";
import { DefaultGitService } from "@repo/git-service";
import { createLocalTurnAdmission } from "@legioncode/execution-engine/runtime/desktop/LocalTurnAdmission";

import { APP_SERVER_PROTOCOL_VERSION, MAX_LOCAL_APP_SERVER_REQUEST_BYTES } from "./protocol.js";
import { createLocalAppServer } from "./local-process.js";
import { handleAppServerHttpRequest } from "./server.js";
import { LocalThreadService } from "./local-threads.js";
import { LocalWorkspaceService } from "./local-workspace.js";
import { LocalPersistence } from "@repo/event-store/local";
import { LocalPersistenceError } from "@repo/event-store/errors";
import { HarnessObservationIngestor, RuntimeLifecycleCoordinator } from "@repo/runtime-kernel";
import {
  EVENT_SCHEMA_VERSION,
  HarnessSelectionSchema,
  LifecycleEventSchema,
  createTurnId,
  observedDelegationIdentityInput,
  ObservedDelegationSchema,
  type LifecycleEvent,
  type TurnAdmission,
  ModelIdSchema,
  ProviderIdSchema,
  WorkerIdSchema,
  PermissionProfileIdSchema,
  LocalWorkspaceGrantSchema,
  PlatformEventSchema,
  ThreadSchema,
  TurnAdmissionSchema,
} from "@repo/platform-protocol";
import { getBuiltinRegistry, builtinProviderRegistry } from "@repo/provider-core";

const credential = "local-test-credential";
const liveServers: Awaited<ReturnType<typeof createLocalAppServer>>[] = [];
const temporaryDirectories: string[] = [];
const fixtureMetadataDirectories = new Map<string, string>();

afterEach(async () => {
  await Promise.all(liveServers.splice(0).map((server) => server.requestShutdown()));
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
  fixtureMetadataDirectories.clear();
  vi.restoreAllMocks();
});

describe("local App Server HTTP integration", () => {
  it("serves workspace and thread commands through one envelope and replays after restart", async () => {
    const { storageDirectory, workspacePath } = await fixture();
    const firstServer = await start(storageDirectory);
    const baseUrl = serverUrl(firstServer);
    const initialize = await send(baseUrl, "initialize", {
      client: { id: "test-client", version: "0.1.0" },
      requestedCapabilities: ["workspace-selection-v1"],
    });
    expect(initialize).toMatchObject({ ok: true, method: "initialize", result: { environment: "local" } });

    const grant = await send(baseUrl, "workspace/grant", { path: workspacePath });
    expect(grant).toMatchObject({ ok: true, method: "workspace/grant", result: { grant: { readiness: "ready" } } });
    const created = await send(baseUrl, "thread/create", { title: "First thread" });
    const threadId = (created as { result: { thread: { id: string } } }).result.thread.id;
    expect(created).toMatchObject({ ok: true, method: "thread/create", result: { thread: { title: "First thread" } } });

    const renamed = await send(baseUrl, "thread/rename", { threadId, title: "Renamed" });
    await send(baseUrl, "thread/archive", { threadId });
    await send(baseUrl, "thread/unarchive", { threadId });
    expect((renamed as { result: { thread: unknown } }).result.thread).toMatchObject({ title: "Renamed" });
    await expect(send(baseUrl, "thread/get", { threadId })).resolves.toMatchObject({
      ok: true,
      result: { thread: { title: "Renamed", status: "active" } },
    });

    await close(firstServer);
    const replayThread = ThreadSchema.parse((created as { result: { thread: unknown } }).result.thread);
    const admissionInput = {
      thread: replayThread, workspaceId: replayThread.workspaceId,
      clientRequestId: "runtime-replay-parent", prompt: "Replay fixture",
      providerId: ProviderIdSchema.parse("openai"), modelId: ModelIdSchema.parse("gpt-4o"),
      workerId: WorkerIdSchema.parse("worker_localreplayfixture"),
      permissionProfileId: PermissionProfileIdSchema.parse("perm_localreplayfixture"),
    };
    const persisted = new LocalPersistence({ storageDirectory });
    const draftAdmission = createLocalTurnAdmission(admissionInput);
    const harnessSelection = {
      environmentId: persisted.environmentId,
      selectionRevision: 1,
      selection: { harness: "codex" as const, instanceId: "fixture-instance", connectionId: "fixture-connection", modelId: draftAdmission.run.modelId },
    };
    const parentAdmission = TurnAdmissionSchema.parse({
      ...draftAdmission,
      run: { ...draftAdmission.run, harnessSelection },
      userMessage: { ...draftAdmission.userMessage, content: { ...draftAdmission.userMessage.content, harnessSelection } },
    });
    const turnId = parentAdmission.turn.id;
    const runAttemptId = parentAdmission.runAttemptId;
    const unfinishedAdmission = createLocalTurnAdmission({
      ...admissionInput, clientRequestId: "runtime-replay-unfinished",
      thread: { ...replayThread, activeLeafItemId: parentAdmission.userMessage.id, lastTerminalTurnId: turnId },
    });
    const unfinishedTurnId = unfinishedAdmission.turn.id;
    const unfinished = LifecycleEventSchema.parse({
      eventId: `evt_${crypto.randomUUID().replaceAll("-", "")}`,
      threadId, turnId: unfinishedTurnId, runAttemptId: unfinishedAdmission.runAttemptId,
      sequence: 1, idempotencyKey: "runtime-replay:unfinished",
      producer: { kind: "runtime_kernel", id: admissionInput.workerId },
      schemaVersion: 1, createdAt: new Date().toISOString(), type: "turn.queued", payload: {},
    });
    let events: readonly LifecycleEvent[];
    try {
      await persisted.turnAdmissions.admit(parentAdmission);
      const lifecycle = new RuntimeLifecycleCoordinator({
        threadId: replayThread.id, turnId, runAttemptId, workspaceId: replayThread.workspaceId,
        producerId: admissionInput.workerId, sink: persisted.lifecycleEvents,
        clock: { now: () => new Date().toISOString() },
      });
      await lifecycle.start();
      await ingestProviderDelegation(persisted, parentAdmission, lifecycle);
      await lifecycle.interrupt("Finish replay fixture");
      events = (await persisted.lifecycleEvents.replay({ turnId, afterSequence: null, limit: 30 })).events;
      await persisted.turnAdmissions.admit(unfinishedAdmission);
      await persisted.lifecycleEvents.append(unfinished);
    } finally { persisted.close(); }
    const restarted = await start(storageDirectory);
    const restartedUrl = serverUrl(restarted);
    await expect(send(restartedUrl, "thread/list", {})).resolves.toMatchObject({
      ok: true,
      result: { threads: [{ id: threadId, title: "Renamed", status: "active" }] },
    });
    await expect(send(restartedUrl, "turn/lifecycleEvents", { turnId: unfinishedTurnId })).resolves.toMatchObject({
      ok: true, result: { events: [unfinished], nextSequence: 1 },
    });
    await expect(send(restartedUrl, "turn/lifecycleEvents", { turnId, limit: 2 })).resolves.toMatchObject({
      ok: true, result: { events: events.slice(0, 2), nextSequence: 2 },
    });
    await expect(send(restartedUrl, "turn/lifecycleEvents", { turnId, afterSequence: 3, limit: 1 })).resolves.toMatchObject({
      ok: true, result: { events: [expect.objectContaining({ type: "delegation.observed", payload: expect.objectContaining({ status: "working", reportedModel: null }) })], nextSequence: 4 },
    });
    await expect(send(restartedUrl, "turn/lifecycleEvents", { turnId, afterSequence: 4, limit: 1 })).resolves.toMatchObject({
      ok: true, result: { events: [expect.objectContaining({ type: "delegation.observed", payload: expect.objectContaining({ status: "completed", reportedModel: null }) })], nextSequence: 5 },
    });
    await expect(send(restartedUrl, "turn/lifecycleEvents", { turnId, afterSequence: 5 })).resolves.toMatchObject({
      ok: true, result: { events: events.slice(5), nextSequence: events.length },
    });
    await expect(send(restartedUrl, "turn/lifecycleEvents", { turnId, afterSequence: events.length })).resolves.toMatchObject({
      ok: true, result: { events: [], nextSequence: null },
    });
    await expect(send(restartedUrl, "turn/lifecycleEvents", { turnId: createTurnId() })).resolves.toMatchObject({
      ok: false, error: { code: "not_found" },
    });
    await expect(send(restartedUrl, "turn/lifecycleEvents", { turnId, backend: "cloudflare_agents" })).resolves.toMatchObject({
      ok: false, error: { code: "invalid_request" },
    });
    const otherWorkspace = await fixture();
    await send(restartedUrl, "workspace/grant", { path: otherWorkspace.workspacePath });
    await send(restartedUrl, "workspace/revoke", { workspaceId: parentAdmission.run.workspaceId });
    await expect(send(restartedUrl, "turn/lifecycleEvents", { turnId })).resolves.toMatchObject({
      ok: false, error: { code: "not_found" },
    });
    await send(restartedUrl, "workspace/revoke", {});
    const revokedReplay = await send(restartedUrl, "turn/lifecycleEvents", { turnId });
    expect(revokedReplay.ok).toBe(false);
    expect(revokedReplay).not.toHaveProperty("result");
    await expect(send(restartedUrl, "workspace/current", {})).resolves.toMatchObject({
      ok: true,
      result: { grant: null },
    });
    expect(restarted.listening).toBe(true);
  });

  it("migrates legacy Thread and workspace records before serving replay", async () => {
    const { storageDirectory, workspacePath } = await fixture();
    const timestamp = "2026-09-20T00:00:00.000Z";
    const grant = LocalWorkspaceGrantSchema.parse({
      workspaceId: "wrk_localworkspace",
      displayName: "repository",
      repositoryIdentity: "github.com/example/repository",
      branch: "main",
      readiness: "ready",
      capabilities: ["filesystem", "git"],
      reason: null,
      grantedAt: timestamp,
    });
    const thread = ThreadSchema.parse({
      id: "thr_legacythread",
      userId: "usr_localdesktop",
      workspaceId: grant.workspaceId,
      title: "Legacy local thread",
      titleSource: "user",
      titleVersion: 1,
      titleStatus: "ready",
      lastTerminalTurnId: null,
      status: "active",
      pinnedAt: null,
      archivedAt: null,
      activeRunId: null,
      activeLeafItemId: null,
      createdAt: timestamp,
      updatedAt: timestamp,
      lastEventSequence: 1,
    });
    const legacyEvent = PlatformEventSchema.parse({
      eventId: "evt_legacythread1",
      cursor: "cursor_legacythread1",
      sequence: 1,
      createdAt: timestamp,
      threadId: thread.id,
      workspaceId: grant.workspaceId,
      runId: null,
      scopeType: "thread",
      scopeId: thread.id,
      type: "thread.created",
      payload: { thread },
      idempotencyKey: `thread-created:${thread.id}`,
      producer: { kind: "control_plane", id: "local-app-server" },
      schemaVersion: EVENT_SCHEMA_VERSION,
    });
    const legacyEventBytes = JSON.stringify({ version: 1, events: [legacyEvent] });
    const legacyGrantBytes = JSON.stringify({ version: 1, path: await realpath(workspacePath), grant });
    await writeFile(join(storageDirectory, "thread-events.json"), legacyEventBytes);
    await writeFile(join(storageDirectory, "workspace-grant.json"), legacyGrantBytes);

    const server = await start(storageDirectory);
    const baseUrl = serverUrl(server);
    await expect(send(baseUrl, "workspace/current", {})).resolves.toMatchObject({
      ok: true,
      result: { grant: { workspaceId: grant.workspaceId, readiness: "missing", reason: "Explicit workspace regrant is required" } },
    });
    await expect(send(baseUrl, "thread/list", {})).resolves.toMatchObject({
      ok: false,
    });
    const regranted = await send(baseUrl, "workspace/grant", { path: workspacePath });
    expect(regranted).toMatchObject({ ok: true, result: { grant: { readiness: "ready" } } });
    const regrantedWorkspaceId = (regranted as { result: { grant: { workspaceId: string } } }).result.grant.workspaceId;
    expect(regrantedWorkspaceId).not.toBe(grant.workspaceId);
    await expect(send(baseUrl, "thread/list", {})).resolves.toMatchObject({ ok: true, result: { threads: [] } });
    await expect(send(baseUrl, "thread/get", { threadId: thread.id })).resolves.toMatchObject({ ok: false, error: { code: "invalid_request" } });
    await close(server);
    const persisted = new LocalPersistence({ storageDirectory });
    try {
      await expect(persisted.events.listAll()).resolves.toEqual([legacyEvent]);
      await expect(persisted.workspaceGrants.read()).resolves.toMatchObject({
        version: 2,
        grant: { workspaceId: regrantedWorkspaceId, readiness: "ready" },
        gitMetadataIdentity: expect.stringMatching(/^gitdir-v1:/u),
      });
    } finally { persisted.close(); }
    expect(await readFile(join(storageDirectory, "legacy", "thread-events.json"), "utf8")).toBe(legacyEventBytes);
    expect(await readFile(join(storageDirectory, "legacy", "workspace-grant.json"), "utf8")).toBe(legacyGrantBytes);
    const reopened = await start(storageDirectory);
    await expect(send(serverUrl(reopened), "workspace/current", {})).resolves.toMatchObject({
      ok: true,
      result: { grant: { workspaceId: regrantedWorkspaceId, readiness: "ready" } },
    });
    await expect(send(serverUrl(reopened), "thread/get", { threadId: thread.id })).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_request" },
    });
  });

  it("refuses corrupt legacy persistence before creating a listening server", async () => {
    const { storageDirectory } = await fixture();
    const corruptPath = join(storageDirectory, "thread-events.json");
    const corruptData = "not-json-and-must-be-preserved";
    await writeFile(corruptPath, corruptData);

    let startupError: unknown;
    try {
      await createLocalAppServer({ credential, serverVersion: "test", storageDirectory });
    } catch (error) {
      startupError = error;
    }
    expect(startupError).toBeInstanceOf(LocalPersistenceError);
    expect((startupError as Error).message).not.toContain(storageDirectory);
    expect(await readFile(corruptPath, "utf8")).toBe(corruptData);
  });

  it("reports a closed local database as server unavailable, not invalid input", async () => {
    const { storageDirectory } = await fixture();
    const persistence = new LocalPersistence({ storageDirectory });
    const workspaceService = new LocalWorkspaceService({
      workspaceGrants: persistence.workspaceGrants,
    });
    const threadService = new LocalThreadService({
      events: persistence.events,
      getWorkspace: () => workspaceService.getCurrent(),
    });
    persistence.close();

    const result = await handleAppServerHttpRequest(
      {
        method: "POST",
        path: "/app-server/request",
        host: "127.0.0.1:1234",
        origin: "http://127.0.0.1:1234",
        authorization: `Bearer ${credential}`,
        contentType: "application/json",
        rawBody: JSON.stringify({
          protocolVersion: APP_SERVER_PROTOCOL_VERSION,
          method: "workspace/current",
          params: {},
        }),
      },
      {
        environment: "local",
        serverId: "test",
        serverVersion: "test",
        credential,
        workspaceService,
        threadService,
      },
    );

    expect(result.statusCode).toBe(503);
    expect(result.payload).toMatchObject({
      method: "workspace/current",
      ok: false,
      error: { code: "server_unavailable", message: "App Server storage is unavailable" },
    });
    expect(JSON.stringify(result.payload)).not.toContain(storageDirectory);
  });

  it("rejects unauthorized, non-loopback, oversized, malformed, and unknown requests", async () => {
    const { storageDirectory } = await fixture();
    const baseUrl = serverUrl(await start(storageDirectory));

    await expect(send(baseUrl, "initialize", {
      client: { id: "test-client", version: "0.1.0" },
      requestedCapabilities: [],
    }, "wrong")).resolves.toMatchObject({ code: "unauthorized" });
    await expect(send(baseUrl, "initialize", {
      client: { id: "test-client", version: "0.1.0" },
      requestedCapabilities: [],
    }, credential, "https://attacker.example")).resolves.toMatchObject({ code: "unauthorized" });

    const oversized = await fetch(`${baseUrl}/app-server/request`, {
      method: "POST",
      headers: { authorization: `Bearer ${credential}`, "content-type": "application/json" },
      body: "x".repeat(MAX_LOCAL_APP_SERVER_REQUEST_BYTES + 1),
    });
    expect(oversized.status).toBe(413);

    const unknown = await rawRequest(baseUrl, {
      method: "POST",
      host: "attacker.example",
      authorization: `Bearer ${credential}`,
      body: JSON.stringify({ protocolVersion: APP_SERVER_PROTOCOL_VERSION, method: "unknown", params: {} }),
    });
    expect(unknown.status).toBe(403);

    const malformed = await fetch(`${baseUrl}/app-server/request`, {
      method: "POST",
      headers: { authorization: `Bearer ${credential}`, "content-type": "application/json" },
      body: JSON.stringify({ protocolVersion: APP_SERVER_PROTOCOL_VERSION, method: "thread/list", params: { extra: true } }),
    });
    expect(malformed.status).toBe(400);
    await expect(malformed.json()).resolves.toMatchObject({ ok: false, method: "thread/list", error: { code: "invalid_request" } });

    const unknownMethod = await fetch(`${baseUrl}/app-server/request`, {
      method: "POST",
      headers: { authorization: `Bearer ${credential}`, "content-type": "application/json" },
      body: JSON.stringify({ protocolVersion: APP_SERVER_PROTOCOL_VERSION, method: "unknown", params: {} }),
    });
    expect(unknownMethod.status).toBe(400);
    await expect(unknownMethod.json()).resolves.toMatchObject({ code: "invalid_request" });
  });

  it("rejects an unresolved workspace selection token at the local server boundary", async () => {
    const { storageDirectory } = await fixture();
    const baseUrl = serverUrl(await start(storageDirectory));
    await expect(send(baseUrl, "workspace/grant", { selectionToken: "opaque-picker-token" })).resolves.toMatchObject({
      ok: false,
      method: "workspace/grant",
      error: { code: "invalid_request" },
    });
  });

  it("serves registry-backed providers and persists only a verified provider/model selection", async () => {
    const { storageDirectory } = await fixture();
    const server = await start(storageDirectory);
    const baseUrl = serverUrl(server);
    const catalog = await send(baseUrl, "provider/catalog", {});
    const expectedProviders = getBuiltinRegistry().providers.filter((provider) =>
      provider.launchStage === "supported" && provider.authModes.includes("api_key"),
    );
    expect(catalog).toMatchObject({ ok: true, result: { providers: expectedProviders } });

    const provider = expectedProviders.find((entry) => builtinProviderRegistry.listModels(entry.providerId).length > 0);
    if (!provider) throw new Error("Test registry has no supported API-key model");
    const models = await send(baseUrl, "provider/models", { providerId: provider.providerId });
    expect(models).toMatchObject({
      ok: true,
      result: {
        providerId: provider.providerId,
        models: [{ providerId: provider.providerId }],
        metadata: { source: "registry", status: "available" },
      },
    });
    const modelId = builtinProviderRegistry.listModels(provider.providerId)[0]!.modelId;

    await expect(send(baseUrl, "provider/select", { providerId: provider.providerId, modelId }))
      .resolves.toMatchObject({ ok: false, method: "provider/select" });
    await expect(send(baseUrl, "provider/current", {})).resolves.toMatchObject({ ok: true, result: { selection: null } });
    await expect(send(baseUrl, "provider/select", { providerId: provider.providerId, modelId }, credential, undefined, "{bad"))
      .resolves.toMatchObject({ code: "invalid_request" });
    await expect(send(baseUrl, "provider/select", { providerId: provider.providerId, modelId }, credential, undefined,
      JSON.stringify({ providerId: provider.providerId === "openai" ? "groq" : "openai", status: "present" })))
      .resolves.toMatchObject({ ok: false, method: "provider/select" });
    await expect(send(baseUrl, "provider/select", { providerId: provider.providerId, modelId: "unregistered-model" }, credential, undefined,
      JSON.stringify({ providerId: provider.providerId, status: "present" })))
      .resolves.toMatchObject({ ok: false, method: "provider/select" });

    const secretSentinel = "provider-secret-never-transmitted";
    const secretConfigurationResponse = await send(baseUrl, "provider/select", {
      providerId: provider.providerId,
      modelId,
    }, credential, undefined, JSON.stringify({
      providerId: provider.providerId,
      status: "present",
      secret: secretSentinel,
    }));
    expect(secretConfigurationResponse).toMatchObject({ code: "invalid_request" });
    expect(JSON.stringify(secretConfigurationResponse)).not.toContain(secretSentinel);
    const selected = await send(baseUrl, "provider/select", { providerId: provider.providerId, modelId }, credential, undefined,
      JSON.stringify({ providerId: provider.providerId, status: "present" }));
    expect(selected).toMatchObject({ ok: true, result: { selection: { providerId: provider.providerId, modelId } } });
    expect(JSON.stringify(selected)).not.toContain(secretSentinel);
    await close(server);
    const restarted = await start(storageDirectory);
    await expect(send(serverUrl(restarted), "provider/current", {})).resolves.toMatchObject({
      ok: true,
      result: { selection: { providerId: provider.providerId, modelId } },
    });
    await expect(send(serverUrl(restarted), "provider/clear", {})).resolves.toMatchObject({
      ok: true,
      result: { selection: null },
    });
    await expect(send(serverUrl(restarted), "provider/current", {})).resolves.toMatchObject({
      ok: true,
      result: { selection: null },
    });
    const persistedBytes = await readFile(join(storageDirectory, "local-events.sqlite"));
    expect(persistedBytes.toString("utf8")).not.toContain(secretSentinel);
  });
});

async function ingestProviderDelegation(
  persistence: LocalPersistence,
  admission: TurnAdmission,
  lifecycle: RuntimeLifecycleCoordinator,
) {
  const { id: runId, userId, workspaceId, threadId, permissionProfileId, harnessSelection } = admission.run;
  const turnId = admission.turn.id;
  const runAttemptId = admission.runAttemptId;
  const selection = HarnessSelectionSchema.parse({
    ...harnessSelection?.selection, userId, workspaceId, threadId, runId, turnId, runAttemptId,
    environmentId: harnessSelection?.environmentId, selectionRevision: harnessSelection?.selectionRevision,
    workspaceGrantId: workspaceId, authOwnerGeneration: 1, policyId: permissionProfileId, policyRevision: "1",
    billingSource: "external", runtimeVersion: "fixture", protocolVersion: "fixture", transport: "codex_app_server_stdio",
  });
  const stored = { userId, sessionId: threadId, runId, workspaceId, threadId, turnId, runAttemptId, selectionJson: JSON.stringify(selection) };
  const origin = {
    instanceId: selection.instanceId, externalSessionId: "fixture-provider-parent",
    processGeneration: crypto.randomUUID(), authOwnerGeneration: selection.authOwnerGeneration,
  };
  const { instanceId, externalSessionId, processGeneration } = origin;
  const session = { runAttemptId, instanceId, externalSessionId, processGeneration };
  await persistence.harnessBindings.freezeAndClaim({ selection: stored, claimId: "fixture-claim" });
  await persistence.harnessBindings.attach({ selection: stored, origin, expectedProcessGeneration: null });
  const observations = persistence.createHarnessObservationCommitPort(stored);
  const ingestor = new HarnessObservationIngestor({
    selection, session, lifecycle, persistence: observations,
    onApproval: vi.fn(), onUserInput: vi.fn(), onWithdrawal: vi.fn(),
  });
  const providerChildId = "fixture-provider-child";
  const identity = observedDelegationIdentityInput("codex", runAttemptId, providerChildId);
  const delegation = {
    delegationId: `dlg_${createHash("sha256").update(identity).digest("hex")}`,
    provider: "codex", providerChildId, title: "Inspect event replay", reportedModel: null,
  };
  const working = {
    session, sequence: 1, externalTurnId: "fixture-provider-turn",
    payload: { kind: "delegation_observed" as const, delegation: ObservedDelegationSchema.parse({ ...delegation, status: "working" }) },
  };
  await expect(observations.commit({ observation: working, events: [] })).rejects.toMatchObject({ code: "corrupt" });
  await expect(ingestor.observe(working)).resolves.toMatchObject({ committedSequence: 1 });
  await expect(ingestor.observe(working)).resolves.toMatchObject({ committedSequence: 1 });
  await expect(ingestor.observe({
    ...working, sequence: 2,
    payload: { ...working.payload, delegation: { ...delegation, status: "completed" } },
  })).resolves.toMatchObject({ committedSequence: 2 });
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "legioncode-app-server-http-"));
  temporaryDirectories.push(root);
  const storageDirectory = join(root, "storage");
  await mkdir(storageDirectory, { recursive: true });
  const workspacePath = join(root, "repository");
  await mkdir(workspacePath);
  execFileSync("git", ["init", workspacePath], { stdio: "ignore" });
  execFileSync("git", ["-C", workspacePath, "remote", "add", "origin", "https://github.com/example/repository.git"], { stdio: "ignore" });
  const identity = await lstat(workspacePath, { bigint: true });
  fixtureMetadataDirectories.set(`${identity.dev}:${identity.ino}`, join(await realpath(workspacePath), ".git"));
  return { storageDirectory, workspacePath };
}

async function start(storageDirectory: string) {
  // HTTP/replay contract fixture only. Actual native grant/closure acceptance is
  // proven separately on Mac; Linux intentionally has no native G layout port.
  vi.spyOn(DefaultGitService.prototype, "probeRepository").mockImplementation(async ({ workspaceRoot }) => ({
    repositoryRoot: workspaceRoot, repositoryIdentity: "github.com/example/repository", branch: "main", isDirty: false,
  }));
  const server = await createLocalAppServer({ credential, serverVersion: "test", storageDirectory }, {
    providerModelCatalog: {
      getDiscoveredModels: async (providerId, query) => {
        const models = builtinProviderRegistry.listModels(providerId).map((model) => ({
          id: model.modelId, name: model.displayName, providerId,
          ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
          capabilities: {
            supportsTools: model.supportsTools, supportsVision: model.supportsVision,
            supportsReasoning: model.supportsReasoning,
          },
        }));
        return {
          providerId, view: query.view, models,
          page: { limit: Math.max(1, models.length), hasMore: false },
          metadata: { fetchedAt: new Date().toISOString(), stale: false, source: "registry", status: "available" },
        };
      },
      refreshDiscoveredModels: async (providerId) => ({
        providerId, refreshedAt: new Date().toISOString(), source: "provider_api",
        cacheInvalidated: true, modelsCount: builtinProviderRegistry.listModels(providerId).length,
      }),
    },
    createMetadataInspector: (rootDirectory) => ({
      async inspectGitMetadataLayout() {
        const root = await rootDirectory.stat({ bigint: true });
        const gitDirectory = fixtureMetadataDirectories.get(`${root.dev}:${root.ino}`);
        if (!gitDirectory) throw new Error("Unknown HTTP fixture root");
        const metadata = await lstat(gitDirectory, { bigint: true });
        return {
          kind: "ordinary" as const,
          gitDirectory,
          commonDirectory: gitDirectory,
          backlinkPath: null,
          identity: `gitdir-v1:${[root.dev, root.ino, 0n, 0n, metadata.dev, metadata.ino, 0n, 0n].map((value) => value.toString(16)).join(":")}`,
        };
      },
    }),
    createProbeExecution: async () => ({
      scope: "single_executable_nofork",
      run: async () => { throw new Error("HTTP fixture must use its unit repository probe"); },
    }),
  });
  liveServers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return server;
}

async function close(server: Awaited<ReturnType<typeof createLocalAppServer>>) {
  await server.requestShutdown();
  const index = liveServers.indexOf(server);
  if (index >= 0) liveServers.splice(index, 1);
}

function serverUrl(server: Awaited<ReturnType<typeof createLocalAppServer>>): string {
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Local test server did not bind");
  return `http://127.0.0.1:${address.port}`;
}

async function send(
  baseUrl: string,
  method: string,
  params: Record<string, unknown>,
  auth = credential,
  origin?: string,
  providerConfigurationHeader?: string,
): Promise<Record<string, unknown>> {
  const response = await fetch(`${baseUrl}/app-server/request`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${auth}`,
      "content-type": "application/json",
      ...(origin ? { origin } : {}),
      ...(providerConfigurationHeader !== undefined
        ? { "x-legioncode-provider-configuration": providerConfigurationHeader }
        : {}),
    },
    body: JSON.stringify({ protocolVersion: APP_SERVER_PROTOCOL_VERSION, method, params }),
  });
  return await response.json() as Record<string, unknown>;
}

function rawRequest(baseUrl: string, options: {
  method: string;
  host: string;
  authorization: string;
  body: string;
}) {
  const url = new URL(baseUrl);
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const request = httpRequest({
      hostname: url.hostname,
      port: Number(url.port),
      path: "/app-server/request",
      method: options.method,
      headers: { host: options.host, authorization: options.authorization },
    }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.once("end", () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
    });
    request.once("error", reject);
    request.end(options.body);
  });
}
