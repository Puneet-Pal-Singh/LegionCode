import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  ACTIVITY_PART_KINDS,
  RUN_EVENT_TYPES,
  TOOL_ACTIVITY_FAMILIES,
} from "@repo/shared-types";
import {
  PermissionApprovalStore,
  Run,
  RunEventRecorder,
  RunEventRepository,
  RunRepository,
  RuntimeKernelNativeRunner,
  type RuntimeDurableObjectState,
  type RuntimeStorage,
  createRunCompletedEvent,
  createToolCompletedEvent,
  createToolRequestedEvent,
  createToolStartedEvent,
  tagRuntimeStateSemantics,
} from "@legioncode/execution-engine/runtime";
import type { DurableObjectState } from "@cloudflare/workers-types";
import type { LifecycleEventStore } from "@repo/persistence";
import {
  ApprovalIdSchema,
  ItemIdSchema,
  RunAttemptIdSchema,
  TaskCheckoutSchema,
  ThreadIdSchema,
  ToolCallIdSchema,
  TurnIdSchema,
  workspaceIdFromExternalId,
} from "@repo/platform-protocol";
import { RuntimeLifecycleCoordinator } from "@repo/runtime-kernel";
import type { Env } from "../types/ai";
import {
  RunEngineRequestHandler,
  type CanonicalRunEventSink,
  type RunEngineRequestLock,
} from "./RunEngineRequestHandler";
import { RunInterruptIdentitySchema } from "./RunInterruptContract";
import { InMemoryRunInterruptRegistry } from "./RunInterruptRegistry";
import { AIService } from "../services/AIService";
import * as executionResources from "./RuntimeExecutionResources";
import { retainNativeAttempt } from "./RetainedNativeAttempt";
import { InMemoryRunApprovalResolutionRegistry } from "./RunApprovalResolutionRegistry";
import type { RunApprovalResolutionRegistry } from "./RunApprovalResolutionRegistry";

describe("RunEngineRequestHandler", () => {
  it("issues one persisted four-id scope before execution starts", async () => {
    const ctx = new MockDurableObjectState();
    const handler = new RunEngineRequestHandler(
      ctx as unknown as DurableObjectState,
      {} as Env,
      runImmediately,
    );

    const response = await handler.handleTurnStartRequest(
      new Request("https://run-engine/turn/start", {
        method: "POST",
        body: JSON.stringify({
          runId: "run_123456",
          sessionId: "session-1",
          clientMessageId: "client-1",
          workspaceId: "00000000-0000-4000-8000-000000000001",
          userId: "user-1",
          correlationId: "corr-1",
          admittedIdentity: admittedIdentity(
            "session-1",
            "client-1",
            "00000000-0000-4000-8000-000000000001",
          ),
        }),
      }),
    );

    expect(response.status).toBe(201);
    const identity = (await response.json()) as Record<string, string>;
    expect(Object.keys(identity).sort()).toEqual([
      "runAttemptId",
      "threadId",
      "turnId",
      "workspaceId",
    ]);
    expect(identity.workspaceId).toBe("00000000-0000-4000-8000-000000000001");
    expect(identity.threadId).toMatch(/^thr_/);
    expect(identity.turnId).toMatch(/^trn_/);
    expect(identity.runAttemptId).toMatch(/^attempt_/);

    const persisted = await ctx.storage.get("turnRuntimeIdentities");
    expect(persisted).toEqual(
      expect.objectContaining({
        [identity.turnId]: expect.objectContaining(identity),
      }),
    );
  });

  it("reconstructs the persisted turn scope after a runtime instance reload", async () => {
    const ctx = new MockDurableObjectState();
    const firstHandler = new RunEngineRequestHandler(
      ctx as unknown as DurableObjectState,
      {} as Env,
      runImmediately,
    );
    const startResponse = await firstHandler.handleTurnStartRequest(
      new Request("https://run-engine/turn/start", {
        method: "POST",
        body: JSON.stringify({
          runId: "run_123456",
          sessionId: "session-1",
          clientMessageId: "client-1",
          workspaceId: "00000000-0000-4000-8000-000000000001",
          userId: "user-1",
          correlationId: "corr-1",
          admittedIdentity: admittedIdentity(
            "session-1",
            "client-1",
            "00000000-0000-4000-8000-000000000001",
          ),
        }),
      }),
    );
    const identity = (await startResponse.json()) as Record<string, string>;

    const reloadedHandler = new RunEngineRequestHandler(
      ctx as unknown as DurableObjectState,
      {} as Env,
      runImmediately,
    );
    const scopeResponse = await reloadedHandler.handleTurnScopeRequest(
      new Request(
        "https://run-engine/turn/scope?runId=run_123456&sessionId=session-1",
      ),
    );

    expect(scopeResponse.status).toBe(200);
    await expect(scopeResponse.json()).resolves.toEqual(identity);
  });

  it("issues one turn attempt per client message while preserving thread identity", async () => {
    const handler = new RunEngineRequestHandler(
      new MockDurableObjectState() as unknown as DurableObjectState,
      {} as Env,
      runImmediately,
    );
    const start = (clientMessageId: string) =>
      handler.handleTurnStartRequest(
        new Request("https://run-engine/turn/start", {
          method: "POST",
          body: JSON.stringify({
            runId: "run_123456",
            sessionId: "session-1",
            clientMessageId,
            workspaceId: "00000000-0000-4000-8000-000000000001",
            userId: "user-1",
            correlationId: "corr-1",
            admittedIdentity: admittedIdentity(
              "session-1",
              clientMessageId,
              "00000000-0000-4000-8000-000000000001",
            ),
          }),
        }),
      );

    const firstResponse = await start("client-message-1");
    const first = (await firstResponse.json()) as Record<string, string>;
    const secondResponse = await start("client-message-2");
    const second = (await secondResponse.json()) as Record<string, string>;
    const repeatedResponse = await start("client-message-2");
    const repeated = (await repeatedResponse.json()) as Record<string, string>;

    expect(firstResponse.status).toBe(201);
    expect(secondResponse.status).toBe(201);
    expect(repeatedResponse.status).toBe(200);
    expect(second.threadId).toBe(first.threadId);
    expect(second.turnId).not.toBe(first.turnId);
    expect(second.runAttemptId).not.toBe(first.runAttemptId);
    expect(repeated).toEqual(second);
  });

  it("rejects a clientMessageId reused with a different session", async () => {
    const handler = new RunEngineRequestHandler(
      new MockDurableObjectState() as unknown as DurableObjectState,
      {} as Env,
      runImmediately,
    );
    const start = (sessionId: string, clientMessageId: string) =>
      handler.handleTurnStartRequest(
        new Request("https://run-engine/turn/start", {
          method: "POST",
          body: JSON.stringify({
            runId: "run_123456",
            sessionId,
            clientMessageId,
            workspaceId: "00000000-0000-4000-8000-000000000001",
            userId: "user-1",
            correlationId: "corr-1",
            admittedIdentity: admittedIdentity(
              sessionId,
              clientMessageId,
              "00000000-0000-4000-8000-000000000001",
            ),
          }),
        }),
      );

    await start("session-1", "client-message-shared");
    const conflictResponse = await start("session-2", "client-message-shared");

    expect(conflictResponse.status).toBe(409);
    await expect(conflictResponse.json()).resolves.toMatchObject({
      code: "CLIENT_MESSAGE_ID_CONFLICT",
    });
  });

  it("produces disjoint scopes for two chats with different session and run ids", async () => {
    const ctxA = new MockDurableObjectState();
    const ctxB = new MockDurableObjectState();
    const handlerA = new RunEngineRequestHandler(
      ctxA as unknown as DurableObjectState,
      {} as Env,
      runImmediately,
    );
    const handlerB = new RunEngineRequestHandler(
      ctxB as unknown as DurableObjectState,
      {} as Env,
      runImmediately,
    );

    const responseA = await handlerA.handleTurnStartRequest(
      new Request("https://run-engine/turn/start", {
        method: "POST",
        body: JSON.stringify({
          runId: "run_chat_a",
          sessionId: "session-a",
          clientMessageId: "msg-1-a",
          workspaceId: "00000000-0000-4000-8000-000000000001",
          userId: "user-1",
          correlationId: "corr-a",
          admittedIdentity: admittedIdentity(
            "session-a",
            "msg-1-a",
            "00000000-0000-4000-8000-000000000001",
          ),
        }),
      }),
    );
    const responseB = await handlerB.handleTurnStartRequest(
      new Request("https://run-engine/turn/start", {
        method: "POST",
        body: JSON.stringify({
          runId: "run_chat_b",
          sessionId: "session-b",
          clientMessageId: "msg-1-b",
          workspaceId: "00000000-0000-4000-8000-000000000001",
          userId: "user-1",
          correlationId: "corr-b",
          admittedIdentity: admittedIdentity(
            "session-b",
            "msg-1-b",
            "00000000-0000-4000-8000-000000000001",
          ),
        }),
      }),
    );

    expect(responseA.status).toBe(201);
    expect(responseB.status).toBe(201);
    const scopeA = (await responseA.json()) as Record<string, string>;
    const scopeB = (await responseB.json()) as Record<string, string>;

    expect(scopeA.turnId).not.toBe(scopeB.turnId);
    expect(scopeA.threadId).not.toBe(scopeB.threadId);
    expect(scopeA.runAttemptId).not.toBe(scopeB.runAttemptId);
  });

  it("allows the same session to continue with a new turn", async () => {
    const handler = new RunEngineRequestHandler(
      new MockDurableObjectState() as unknown as DurableObjectState,
      {} as Env,
      runImmediately,
    );
    const start = (clientMessageId: string) =>
      handler.handleTurnStartRequest(
        new Request("https://run-engine/turn/start", {
          method: "POST",
          body: JSON.stringify({
            runId: "run_123456",
            sessionId: "session-1",
            clientMessageId,
            workspaceId: "00000000-0000-4000-8000-000000000001",
            userId: "user-1",
            correlationId: "corr-1",
            admittedIdentity: admittedIdentity(
              "session-1",
              clientMessageId,
              "00000000-0000-4000-8000-000000000001",
            ),
          }),
        }),
      );

    const first = (await (await start("msg-1")).json()) as Record<
      string,
      string
    >;
    const second = (await (await start("msg-2")).json()) as Record<
      string,
      string
    >;

    expect(second.threadId).toBe(first.threadId);
    expect(second.turnId).not.toBe(first.turnId);
    expect(second.runAttemptId).not.toBe(first.runAttemptId);
  });

  it("imports the exact server-admitted revision identity into runtime cache", async () => {
    const handler = new RunEngineRequestHandler(
      new MockDurableObjectState() as unknown as DurableObjectState,
      {} as Env,
      runImmediately,
    );
    const start = (body: Record<string, unknown>) =>
      handler.handleTurnStartRequest(
        new Request("https://run-engine/turn/start", {
          method: "POST",
          body: JSON.stringify({
            runId: "run_123456",
            sessionId: "session-1",
            workspaceId: "00000000-0000-4000-8000-000000000001",
            userId: "user-1",
            correlationId: "corr-1",
            ...body,
            admittedIdentity: admittedIdentity(
              "session-1",
              String(body.clientMessageId),
              "00000000-0000-4000-8000-000000000001",
              typeof body.revisionOfTurnId === "string"
                ? body.revisionOfTurnId
                : undefined,
            ),
          }),
        }),
      );

    const originalResponse = await start({
      clientMessageId: "original-message",
      userId: "user-1",
    });
    const original = (await originalResponse.json()) as Record<string, string>;
    const revisionResponse = await start({
      clientMessageId: "revised-message",
      userId: "user-1",
      revisionOfTurnId: original.turnId,
    });

    expect(revisionResponse.status).toBe(201);
    await expect(revisionResponse.json()).resolves.toMatchObject({
      revisionOfTurnId: original.turnId,
    });

    expect(revisionResponse.status).toBe(201);
  });

  it("admits an explicit revision after a non-retryable provider failure", async () => {
    const lifecycleEventStore = {
      replay: vi.fn(async () => ({
        events: [
          {
            type: "turn.failed",
            payload: { outcome: { failure: { retryable: false } } },
          },
        ],
        nextSequence: null,
      })),
    } as unknown as LifecycleEventStore;
    const handler = new RunEngineRequestHandler(
      new MockDurableObjectState() as unknown as DurableObjectState,
      {} as Env,
      runImmediately,
      undefined,
      { lifecycleEventStore },
    );
    const start = (body: Record<string, unknown>) =>
      handler.handleTurnStartRequest(
        new Request("https://run-engine/turn/start", {
          method: "POST",
          body: JSON.stringify({
            runId: "run_123456",
            sessionId: "session-1",
            workspaceId: "00000000-0000-4000-8000-000000000001",
            correlationId: "corr-1",
            userId: "user-1",
            ...body,
            admittedIdentity: admittedIdentity(
              "session-1",
              String(body.clientMessageId),
              "00000000-0000-4000-8000-000000000001",
              typeof body.revisionOfTurnId === "string"
                ? body.revisionOfTurnId
                : undefined,
            ),
          }),
        }),
      );

    const originalResponse = await start({
      clientMessageId: "original-message",
    });
    const original = (await originalResponse.json()) as Record<string, string>;
    const revisionResponse = await start({
      clientMessageId: "revised-message",
      revisionOfTurnId: original.turnId,
    });

    expect(revisionResponse.status).toBe(201);
    await expect(revisionResponse.json()).resolves.toMatchObject({
      revisionOfTurnId: original.turnId,
    });
  });

  it("returns the latest server-issued workspace scope for Git callers", async () => {
    const ctx = new MockDurableObjectState();
    const resolveActiveCheckout = vi.fn(async () =>
      TaskCheckoutSchema.parse({
        kind: "task_checkout",
        checkoutId: "checkout_123456",
        snapshotId: "wsnap_123456",
        workspaceId: "wrk_00000000-0000-4000-8000-000000000001",
        threadId: "thr_placeholder",
        turnId: "trn_placeholder",
        runAttemptId: "attempt_placeholder",
        secureSessionId: "sess_secure001",
        leaseId: "lease_123456",
        sandboxId: "sandbox-123456",
        filesystemRoot: "/home/sandbox/checkouts/checkout_123456",
        gitDir: "/home/sandbox/checkouts/checkout_123456/.git",
        indexFile: "/home/sandbox/checkouts/checkout_123456/.git/index",
        workingBranch: "task/checkout-123456",
        startTreeId: "a".repeat(40),
        generation: 1,
        status: "active",
        settledAt: null,
        failureCode: null,
        createdAt: "2026-07-18T12:00:00.000Z",
      }),
    );
    const handler = new RunEngineRequestHandler(
      ctx as unknown as DurableObjectState,
      {} as Env,
      runImmediately,
      undefined,
      {
        taskCheckoutScopeResolver: { resolveActiveCheckout },
      },
    );

    await handler.handleTurnStartRequest(
      new Request("https://run-engine/turn/start", {
        method: "POST",
        body: JSON.stringify({
          runId: "run_123456",
          sessionId: "session-1",
          clientMessageId: "client-workspace-scope",
          workspaceId: "00000000-0000-4000-8000-000000000001",
          userId: "user-1",
          correlationId: "corr-1",
          admittedIdentity: admittedIdentity(
            "session-1",
            "client-workspace-scope",
            "00000000-0000-4000-8000-000000000001",
          ),
        }),
      }),
    );

    const response = await handler.handleWorkspaceScopeRequest(
      new Request("https://run-engine/scope?runId=run_123456"),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      runId: "run_123456",
      workspaceId: "00000000-0000-4000-8000-000000000001",
      root: "/home/sandbox/checkouts/checkout_123456",
    });
    expect(resolveActiveCheckout).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: "run_123456",
        workspaceId: "00000000-0000-4000-8000-000000000001",
      }),
      "workspace-scope:run_123456",
    );
  });

  it("rejects workspace scope resolution before turn bootstrap", async () => {
    const handler = new RunEngineRequestHandler(
      new MockDurableObjectState() as unknown as DurableObjectState,
      {
        AUTH_TURN_ADMISSION_REPOSITORY: {
          getByTurnId: async () => null,
        },
      } as unknown as Env,
      runImmediately,
    );

    const response = await handler.handleWorkspaceScopeRequest(
      new Request("https://run-engine/scope?runId=run_123456"),
    );

    expect(response.status).toBe(428);
    await expect(response.json()).resolves.toMatchObject({
      code: "TURN_SCOPE_REQUIRED",
    });
  });

  it("rejects execution when bootstrap identity is not authorized for the run scope", async () => {
    const handler = new RunEngineRequestHandler(
      new MockDurableObjectState() as unknown as DurableObjectState,
      {
        AUTH_TURN_ADMISSION_REPOSITORY: {
          getByTurnId: async () => null,
        },
      } as unknown as Env,
      runImmediately,
    );
    const retained: Promise<unknown>[] = [];
    const accepted = vi.fn(() => new Response("unexpected ACK", { status: 202 }));
    const settled = vi.fn();
    const response = await retainNativeAttempt({
      owner: { waitUntil: operation => { retained.push(operation); } },
      accepted, settled, reportError: error => { throw error; },
      execute: observer => handler.handleExecuteRequest(
      new Request("https://run-engine/execute", {
        method: "POST",
        body: JSON.stringify({
          runId: "run_123456",
          workspaceId: "00000000-0000-4000-8000-000000000001",
          identity: {
            workspaceId: "00000000-0000-4000-8000-000000000001",
            threadId: "thr_123456",
            turnId: "trn_123456",
            runAttemptId: "attempt_123456",
          },
          sessionId: "session-1",
          correlationId: "corr-1",
          input: {
            mode: "build",
            agentType: "coding",
            prompt: "read README",
            sessionId: "session-1",
            orchestratorBackend: "execution-engine-v1",
            executionBackend: "cloudflare_sandbox",
            harnessMode: "platform_owned",
            authMode: "api_key",
          },
          messages: [{ role: "user", content: "read README" }],
        }),
      }), observer),
    });
    await retained[0];
    expect(accepted).not.toHaveBeenCalled();
    expect(settled).not.toHaveBeenCalled();

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      code: "TURN_SCOPE_MISMATCH",
    });
  });

  it("rejects execution without a server-issued bootstrap identity", async () => {
    const handler = new RunEngineRequestHandler(
      new MockDurableObjectState() as unknown as DurableObjectState,
      {} as Env,
      runImmediately,
    );
    const response = await handler.handleExecuteRequest(
      new Request("https://run-engine/execute", {
        method: "POST",
        body: JSON.stringify({
          runId: "run_123456",
          workspaceId: "00000000-0000-4000-8000-000000000001",
          sessionId: "session-1",
          correlationId: "corr-1",
          input: {
            mode: "build",
            agentType: "coding",
            prompt: "read README",
            sessionId: "session-1",
            orchestratorBackend: "execution-engine-v1",
            executionBackend: "cloudflare_sandbox",
            harnessMode: "platform_owned",
            authMode: "api_key",
          },
          messages: [{ role: "user", content: "read README" }],
        }),
      }),
    );

    expect(response.status).toBe(428);
    await expect(response.json()).resolves.toMatchObject({
      code: "TURN_BOOTSTRAP_REQUIRED",
    });
  });

  it("serves run-engine runtime debug metadata with run-engine headers", async () => {
    const ctx = new MockDurableObjectState();
    const handler = new RunEngineRequestHandler(
      ctx as unknown as DurableObjectState,
      {
        RUNTIME_GIT_SHA: "run-engine-sha",
      } as Env,
      runImmediately,
    );

    const response = await handler.handleRuntimeDebugRequest(
      new Request("https://run-engine/debug/runtime"),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("X-LegionCode-Runtime-Name")).toBe(
      "brain-run-engine-do",
    );
    expect(response.headers.get("X-LegionCode-Runtime-Fingerprint")).toContain(
      "brain-run-engine-do:run-engine-sha:",
    );

    const body = (await response.json()) as {
      runtime: { name: string; gitSha: string };
    };
    expect(body.runtime.name).toBe("brain-run-engine-do");
    expect(body.runtime.gitSha).toBe("run-engine-sha");
  });

  it("projects summary counts from canonical runtime events", async () => {
    const ctx = new MockDurableObjectState();
    const runtimeState = tagRuntimeStateSemantics(ctx, "do");
    const runRepo = new RunRepository(runtimeState);
    const eventRepo = new RunEventRepository(runtimeState);

    await runRepo.create(
      new Run(
        "run_123e4567e89b42d3a456426614174000",
        "session-1",
        "RUNNING",
        "coding",
        {
          agentType: "coding",
          prompt: "read README.md and run tests",
          sessionId: "session-1",
        },
      ),
    );

    const toolInput = {
      runId: "run_123e4567e89b42d3a456426614174000",
      sessionId: "session-1",
    };
    await eventRepo.append(
      toolInput.runId,
      createToolRequestedEvent(
        {
          ...toolInput,
          taskId: "task-1",
          toolName: "read_file",
        },
        { path: "README.md" },
      ),
    );
    await eventRepo.append(
      toolInput.runId,
      createToolStartedEvent({
        ...toolInput,
        taskId: "task-1",
        toolName: "read_file",
      }),
    );
    await eventRepo.append(
      toolInput.runId,
      createToolCompletedEvent(
        {
          ...toolInput,
          taskId: "task-1",
          toolName: "read_file",
        },
        "README contents",
        8,
      ),
    );
    await eventRepo.append(
      toolInput.runId,
      createToolRequestedEvent(
        {
          ...toolInput,
          taskId: "task-2",
          toolName: "bash",
        },
        { command: "pnpm test" },
      ),
    );

    const handler = new RunEngineRequestHandler(
      ctx as unknown as DurableObjectState,
      {} as Env,
      runImmediately,
      undefined,
      { canonicalEventSink: createNoopCanonicalEventSink() },
    );

    const response = await handler.handleSummaryRequest(
      new Request(
        "https://brain.local/summary?runId=run_123e4567e89b42d3a456426614174000",
      ),
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      totalTasks: number;
      completedTasks: number;
      failedTasks: number;
      runningTasks: number;
      pendingTasks: number;
      eventCount: number;
      lastEventType: string | null;
    };

    expect(body.totalTasks).toBe(2);
    expect(body.completedTasks).toBe(1);
    expect(body.runningTasks).toBe(0);
    expect(body.pendingTasks).toBe(1);
    expect(body.failedTasks).toBe(0);
    expect(body.eventCount).toBe(4);
    expect(body.lastEventType).toBe("tool.requested");
  });

  it("includes persisted plan artifacts in the summary response", async () => {
    const ctx = new MockDurableObjectState();
    const runtimeState = tagRuntimeStateSemantics(ctx, "do");
    const runRepo = new RunRepository(runtimeState);

    const run = new Run(
      "run_123e4567e89b42d3a456426614174002",
      "session-1",
      "COMPLETED",
      "coding",
      {
        agentType: "coding",
        mode: "plan",
        prompt: "plan the migration",
        sessionId: "session-1",
      },
    );
    run.metadata.planArtifact = {
      id: `${run.id}:plan`,
      createdAt: "2026-03-24T10:00:00.000Z",
      summary: "Inspect the repository before executing the build flow.",
      estimatedSteps: 2,
      tasks: [],
      handoff: {
        targetMode: "build",
        summary: "Move to build with the approved handoff prompt.",
        prompt: "Execute this approved plan in build mode.",
      },
    };
    await runRepo.create(run);

    const handler = new RunEngineRequestHandler(
      ctx as unknown as DurableObjectState,
      {} as Env,
      runImmediately,
      undefined,
      { canonicalEventSink: createNoopCanonicalEventSink() },
    );

    const response = await handler.handleSummaryRequest(
      new Request(
        `https://brain.local/summary?runId=${encodeURIComponent(run.id)}`,
      ),
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      planArtifact?: {
        handoff?: {
          prompt?: string;
          targetMode?: string;
        };
      } | null;
    };

    expect(body.planArtifact?.handoff?.targetMode).toBe("build");
    expect(body.planArtifact?.handoff?.prompt).toBe(
      "Execute this approved plan in build mode.",
    );
  });

  it("includes terminal message metadata in the summary response", async () => {
    const ctx = new MockDurableObjectState();
    const runtimeState = tagRuntimeStateSemantics(ctx, "do");
    const runRepo = new RunRepository(runtimeState);

    const run = new Run(
      "run_123e4567e89b42d3a456426614174003",
      "session-1",
      "COMPLETED",
      "coding",
      {
        agentType: "coding",
        prompt: "ship the UI fix",
        sessionId: "session-1",
      },
    );
    run.metadata.terminalState = "completed";
    run.metadata.terminalMessage = {
      terminalState: "completed",
      changedFileCount: 2,
      lastSuccessfulStep: "create_code_artifact",
      nextAction: "Send the next task when ready.",
    };
    await runRepo.create(run);

    const handler = new RunEngineRequestHandler(
      ctx as unknown as DurableObjectState,
      {} as Env,
      runImmediately,
    );

    const response = await handler.handleSummaryRequest(
      new Request(
        `https://brain.local/summary?runId=${encodeURIComponent(run.id)}`,
      ),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      terminalState: "completed",
      terminalMessage: {
        changedFileCount: 2,
        lastSuccessfulStep: "create_code_artifact",
      },
    });
  });

  it("streams canonical runtime events as NDJSON", async () => {
    const ctx = new MockDurableObjectState();
    const runtimeState = tagRuntimeStateSemantics(ctx, "do");
    const eventRepo = new RunEventRepository(runtimeState);
    const runId = "run_123e4567e89b42d3a456426614174001";

    await eventRepo.append(
      runId,
      createToolRequestedEvent(
        {
          runId,
          sessionId: "session-1",
          taskId: "task-1",
          toolName: "read_file",
        },
        { path: "README.md" },
      ),
    );
    await eventRepo.append(
      runId,
      createToolCompletedEvent(
        {
          runId,
          sessionId: "session-1",
          taskId: "task-1",
          toolName: "read_file",
        },
        "README contents",
        8,
      ),
    );

    const handler = new RunEngineRequestHandler(
      ctx as unknown as DurableObjectState,
      {} as Env,
      runImmediately,
    );

    const response = await handler.handleEventsRequest(
      new Request(`https://brain.local/events?runId=${runId}`),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe(
      "application/x-ndjson; charset=utf-8",
    );

    const lines = (await response.text()).trim().split("\n");
    expect(lines).toHaveLength(2);

    const firstEvent = JSON.parse(lines[0]) as { type: string; runId: string };
    const secondEvent = JSON.parse(lines[1]) as { type: string; runId: string };
    expect(firstEvent.type).toBe(RUN_EVENT_TYPES.TOOL_REQUESTED);
    expect(secondEvent.type).toBe(RUN_EVENT_TYPES.TOOL_COMPLETED);
    expect(firstEvent.runId).toBe(runId);
    expect(secondEvent.runId).toBe(runId);
  });

  it("rejects an interrupt whose canonical identity is not active", async () => {
    const ctx = new MockDurableObjectState();
    const runtimeState = tagRuntimeStateSemantics(ctx, "do");
    const runRepo = new RunRepository(runtimeState);
    const runId = "run_123e4567e89b42d3a456426614174211";
    await runRepo.create(
      new Run(runId, "session-1", "RUNNING", "coding", {
        agentType: "coding",
        prompt: "cancel this run",
        sessionId: "session-1",
      }),
    );

    const handler = new RunEngineRequestHandler(
      ctx as unknown as DurableObjectState,
      {
        AUTH_TURN_ADMISSION_REPOSITORY: { getByTurnId: async () => null },
      } as unknown as Env,
      runImmediately,
      undefined,
      { canonicalEventSink: createNoopCanonicalEventSink() },
    );

    const interruptResponse = await handler.handleInterruptRequest(
      new Request("https://brain.local/interrupt", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          runId,
          workspaceId: "123e4567-e89b-42d3-a456-426614174111",
          sessionId: "session-123456",
          threadId: "thr_123456",
          turnId: "trn_123456",
          runAttemptId: "attempt_123456",
          reason: "User interrupted the turn.",
        }),
      }),
    );

    expect(interruptResponse.status).toBe(409);
  });

  it("dispatches one active interrupt across request-handler instances and replays its terminal settlement", async () => {
    const ctx = new MockDurableObjectState();
    const runtimeState = tagRuntimeStateSemantics(ctx, "do");
    const runRepo = new RunRepository(runtimeState);
    const identity = RunInterruptIdentitySchema.parse({
      runId: "run_123e4567e89b42d3a456426614174213",
      workspaceId: "123e4567-e89b-42d3-a456-426614174111",
      sessionId: "session-1",
      threadId: "thr_123456",
      turnId: "trn_123456",
      runAttemptId: "attempt_123456",
    });
    await runRepo.create(
      new Run(identity.runId, identity.sessionId, "RUNNING", "coding", {
        agentType: "coding",
        prompt: "interrupt this run",
        sessionId: identity.sessionId,
      }),
    );
    await ctx.storage.put("turnToRunMap", {
      [identity.turnId]: identity.runId,
    });
    await ctx.storage.put("turnRuntimeIdentities", {
      [identity.turnId]: identity,
    });

    const interruptRegistry = new InMemoryRunInterruptRegistry();
    const interrupt = vi.fn().mockResolvedValue(undefined);
    interruptRegistry.register(identity.turnId, interrupt);
    let settled = false;
    const lifecycleEventStore = {
      replay: vi.fn(async () => ({
        events: settled ? ([{ type: "turn.interrupted" }] as unknown[]) : [],
        nextSequence: null,
      })),
    } as unknown as LifecycleEventStore;
    const activeAdmission = {
      userId: "user-1",
      sessionId: identity.sessionId,
      clientMessageId: "client-1",
      threadId: identity.threadId,
      turnId: identity.turnId,
      runAttemptId: identity.runAttemptId,
      runId: identity.runId,
      workspaceId: identity.workspaceId,
      revisionOfTurnId: null,
      continuationOfTurnId: null,
      originalPromptId: null,
      continuationTerminalSequence: null,
      state: "admitted",
      executionState: "running",
    };
    const runtimeEnv = {
      AUTH_TURN_ADMISSION_REPOSITORY: {
        getByTurnId: async () => activeAdmission,
      },
    } as unknown as Env;
    const handler = new RunEngineRequestHandler(
      ctx as unknown as DurableObjectState,
      runtimeEnv,
      runImmediately,
      undefined,
      { interruptRegistry, lifecycleEventStore },
    );

    const crossThread = RunInterruptIdentitySchema.parse({
      ...identity,
      threadId: "thr_654321",
    });
    const rejected = await handler.handleInterruptRequest(
      interruptRequest(crossThread),
    );

    expect(rejected.status).toBe(409);
    expect(interrupt).not.toHaveBeenCalled();

    const first = await handler.handleInterruptRequest(
      interruptRequest(identity),
    );

    expect(first.status).toBe(200);
    await expect(first.json()).resolves.toMatchObject({
      accepted: true,
      status: "interrupt_requested",
    });
    expect(interrupt).toHaveBeenCalledTimes(1);
    expect(interrupt).toHaveBeenCalledWith("User interrupted the turn.");

    settled = true;
    const replayHandler = new RunEngineRequestHandler(
      ctx as unknown as DurableObjectState,
      runtimeEnv,
      runImmediately,
      undefined,
      { interruptRegistry, lifecycleEventStore },
    );
    const repeated = await replayHandler.handleInterruptRequest(
      interruptRequest(identity),
    );

    expect(repeated.status).toBe(200);
    await expect(repeated.json()).resolves.toMatchObject({
      accepted: false,
      status: "settled",
      terminalEvent: { type: "turn.interrupted" },
    });
    expect(interrupt).toHaveBeenCalledTimes(1);

    const recoveryAdmission = {
      userId: "user-1",
      sessionId: identity.sessionId,
      clientMessageId: "client-1",
      threadId: identity.threadId,
      turnId: identity.turnId,
      runAttemptId: identity.runAttemptId,
      runId: identity.runId,
      workspaceId: identity.workspaceId,
      revisionOfTurnId: null,
      continuationOfTurnId: null,
      originalPromptId: null,
      continuationTerminalSequence: null,
      state: "admitted",
      executionState: "recovery_required",
    };
    const orphanEvents: unknown[] = [];
    const orphanLifecycleStore = {
      replay: vi.fn(async () => ({ events: orphanEvents, nextSequence: null })),
      appendBatch: vi.fn(async (events: readonly unknown[]) => {
        orphanEvents.push(...events);
        return events;
      }),
    } as unknown as LifecycleEventStore;
    const orphanHandler = new RunEngineRequestHandler(
      ctx as unknown as DurableObjectState,
      {
        AUTH_TURN_ADMISSION_REPOSITORY: {
          getByTurnId: async () => recoveryAdmission,
          markRecoveryRequiredForUnownedStop: async () => true,
        },
      } as unknown as Env,
      runImmediately,
      undefined,
      { lifecycleEventStore: orphanLifecycleStore },
    );
    const orphanStop = await orphanHandler.handleInterruptRequest(
      interruptRequest(identity),
    );

    expect(orphanStop.status).toBe(200);
    await expect(orphanStop.json()).resolves.toMatchObject({
      accepted: true,
      status: "interrupt_requested",
    });
    expect(orphanLifecycleStore.appendBatch).toHaveBeenCalledTimes(0);
    expect(orphanEvents).toHaveLength(0);

    const approvalHistory: unknown[] = [];
    const historySink = {
      appendBatch: vi.fn(async (events: readonly unknown[]) => {
        approvalHistory.push(...events);
        return events;
      }),
    };
    const historyCoordinator = new RuntimeLifecycleCoordinator({
      threadId: ThreadIdSchema.parse(identity.threadId),
      workspaceId: workspaceIdFromExternalId(identity.workspaceId),
      turnId: TurnIdSchema.parse(identity.turnId),
      runAttemptId: RunAttemptIdSchema.parse(identity.runAttemptId),
      sink: historySink,
      producerId: "runtime-approval-stop-test",
      clock: { now: () => "2026-01-01T00:00:00.000Z" },
    });
    await historyCoordinator.start();
    const completedToolItemId = ItemIdSchema.parse("itm_completedtool01");
    const completedToolCallId = ToolCallIdSchema.parse("toolcall_completed01");
    const completedApprovalId = ApprovalIdSchema.parse("appr_completed01");
    const completedApprovalItemId = ItemIdSchema.parse(
      "itm_completedapproval01",
    );
    await historyCoordinator.startToolCall(
      completedToolItemId,
      completedToolCallId,
      "git.status",
      {},
    );
    await historyCoordinator.requestApproval(
      completedToolItemId,
      completedApprovalId,
      completedApprovalItemId,
      {},
    );
    await historyCoordinator.decideApproval(
      completedApprovalId,
      "approved",
      {},
    );
    await historyCoordinator.completeToolCall(completedToolCallId, {
      ok: true,
    });

    const pendingToolItemId = ItemIdSchema.parse("itm_pendingtool001");
    const pendingToolCallId = ToolCallIdSchema.parse("toolcall_pending001");
    const pendingApprovalId = ApprovalIdSchema.parse("appr_pending001");
    const pendingApprovalItemId = ItemIdSchema.parse("itm_pendingapproval01");
    await historyCoordinator.startToolCall(
      pendingToolItemId,
      pendingToolCallId,
      "fs.write",
      {},
    );
    await historyCoordinator.requestApproval(
      pendingToolItemId,
      pendingApprovalId,
      pendingApprovalItemId,
      { options: [{ id: "allow_once" }] },
    );

    const approvalAdmission = { ...activeAdmission, executionState: "running" };
    const approvalLifecycleStore = {
      replay: vi.fn(
        async ({
          afterSequence,
          limit,
        }: {
          afterSequence: number | null;
          limit: number;
        }) => {
          const after = afterSequence ?? 0;
          const events = approvalHistory
            .filter((event) => (event as { sequence: number }).sequence > after)
            .slice(0, limit);
          return {
            events,
            nextSequence: events.length
              ? (events.at(-1) as { sequence: number }).sequence
              : null,
          };
        },
      ),
      appendBatch: vi.fn(async (events: readonly unknown[]) => {
        approvalHistory.push(...events);
        return events;
      }),
    } as unknown as LifecycleEventStore;
    const approvalStopHandler = new RunEngineRequestHandler(
      ctx as unknown as DurableObjectState,
      {
        AUTH_TURN_ADMISSION_REPOSITORY: {
          getByTurnId: async () => approvalAdmission,
          markRecoveryRequiredForUnownedStop: async () => true,
        },
      } as unknown as Env,
      runImmediately,
      undefined,
      { lifecycleEventStore: approvalLifecycleStore },
    );
    const approvalStop = await approvalStopHandler.handleInterruptRequest(
      interruptRequest(identity),
    );

    expect(approvalStop.status).toBe(200);
    await expect(approvalStop.json()).resolves.toMatchObject({
      accepted: true,
      status: "interrupt_requested",
    });
    expect(approvalLifecycleStore.appendBatch).toHaveBeenCalledTimes(0);
    expect(
      (
        approvalLifecycleStore.appendBatch as ReturnType<typeof vi.fn>
      ).mock.calls[0]?.[0].map((event: { type: string }) => event.type),
    ).toEqual(undefined);
    expect(
      approvalHistory.some(
        (event) => (event as { type: string }).type === "tool_call.completed",
      ),
    ).toBe(true);
    expect(
      (
        approvalLifecycleStore.appendBatch as ReturnType<typeof vi.fn>
      ).mock.calls[0]?.[0].some(
        (event: { type: string }) => event.type === "tool_call.completed",
      ),
    ).toBe(undefined);
  });

  it("does not queue interrupt behind the execution lock", async () => {
    const ctx = new MockDurableObjectState();
    const runtimeState = tagRuntimeStateSemantics(ctx, "do");
    const runRepo = new RunRepository(runtimeState);
    const runId = "run_123e4567e89b42d3a456426614174212";
    await runRepo.create(
      new Run(runId, "session-1", "RUNNING", "coding", {
        agentType: "coding",
        prompt: "cancel this run",
        sessionId: "session-1",
      }),
    );

    const withExecutionLock = Object.assign(vi.fn(runImmediately), {
      hasQueuedOrActiveRun: runImmediately.hasQueuedOrActiveRun,
    });
    const handler = new RunEngineRequestHandler(
      ctx as unknown as DurableObjectState,
      {
        AUTH_TURN_ADMISSION_REPOSITORY: { getByTurnId: async () => null },
      } as unknown as Env,
      withExecutionLock,
      undefined,
      { canonicalEventSink: createNoopCanonicalEventSink() },
    );

    const interruptResponse = await handler.handleInterruptRequest(
      new Request("https://brain.local/interrupt", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          runId,
          workspaceId: "123e4567-e89b-42d3-a456-426614174111",
          sessionId: "session-123456",
          threadId: "thr_123456",
          turnId: "trn_123456",
          runAttemptId: "attempt_123456",
          reason: "User interrupted the turn.",
        }),
      }),
    );

    expect(interruptResponse.status).toBe(409);
    expect(withExecutionLock).not.toHaveBeenCalled();

    // The observer can time out or acknowledge Stop while the original SDK body
    // is still pending. Both runner outcomes must retain the physical lease.
    await assertOriginalProviderDrain("fulfilled");
    await assertOriginalProviderDrain("rejected");
    await assertOriginalProviderDrain("fulfilled", "release");
    await assertOriginalProviderDrain("fulfilled", "ack");
    await assertOriginalProviderDrain("fulfilled", "prepare");
    await assertOriginalProviderDrain("fulfilled", "prepare_closed");
    await assertOriginalProviderDrain("fulfilled", "unretained");
    await assertOriginalProviderDrain("fulfilled", "handoff");
    await assertOriginalProviderDrain("fulfilled", "handoff_lost");
    await assertOriginalProviderDrain("fulfilled", "legacy");
    await assertOriginalProviderDrain("fulfilled", undefined, "delegated");
    await assertOriginalProviderDrain("fulfilled", undefined, "delegated", "missing");
    await assertOriginalProviderDrain("fulfilled", undefined, "delegated", "foreign");
    await assertOriginalProviderDrain("fulfilled", undefined, "delegated", "defaults");
    await assertOriginalProviderDrain("fulfilled", undefined, "delegated", "workspace_alias");
    await assertOriginalProviderDrain("fulfilled", undefined, "delegated", "canonical_alias");
    await assertOriginalProviderDrain("fulfilled", undefined, "delegated", "selection_conflict");
    await assertOriginalProviderDrain("fulfilled", undefined, "delegated", "runtime_override");
  });

  it("projects a typed activity feed snapshot", async () => {
    const ctx = new MockDurableObjectState();
    const runtimeState = tagRuntimeStateSemantics(ctx, "do");
    const runRepo = new RunRepository(runtimeState);
    const eventRepo = new RunEventRepository(runtimeState);
    const runId = "run_123e4567e89b42d3a456426614174099";

    const run = new Run(runId, "session-1", "COMPLETED", "coding", {
      agentType: "coding",
      mode: "plan",
      prompt: "Inspect and hand off",
      sessionId: "session-1",
    });
    run.metadata.lifecycleSteps = [
      {
        step: "APPROVAL_WAIT",
        recordedAt: "2026-03-24T10:00:00.000Z",
        detail: "platform approval required",
      },
    ];
    run.metadata.planArtifact = {
      id: `${run.id}:plan`,
      createdAt: "2026-03-24T10:00:02.000Z",
      summary: "Inspect and then execute the build flow.",
      estimatedSteps: 2,
      tasks: [],
      handoff: {
        targetMode: "build",
        summary: "Move to build with the approved handoff prompt.",
        prompt: "Execute this approved plan in build mode.",
      },
    };
    await runRepo.create(run);

    await eventRepo.append(
      runId,
      createToolRequestedEvent(
        {
          runId,
          sessionId: "session-1",
          taskId: "task-1",
          toolName: "bash",
        },
        { command: "pnpm test" },
      ),
    );
    await eventRepo.append(
      runId,
      createToolCompletedEvent(
        {
          runId,
          sessionId: "session-1",
          taskId: "task-1",
          toolName: "bash",
        },
        { content: "ok" },
        8,
      ),
    );
    await eventRepo.append(
      runId,
      createRunCompletedEvent(
        {
          runId,
          sessionId: "session-1",
        },
        12,
        1,
      ),
    );

    const handler = new RunEngineRequestHandler(
      ctx as unknown as DurableObjectState,
      {} as Env,
      runImmediately,
      undefined,
      { canonicalEventSink: createNoopCanonicalEventSink() },
    );

    const response = await handler.handleActivityRequest(
      new Request(`https://brain.local/activity?runId=${runId}`),
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      status: string | null;
      items: Array<{
        kind: string;
        metadata?: { family?: string; command?: string };
      }>;
    };

    expect(body.status).toBe("COMPLETED");
    expect(
      body.items.some((item) => item.kind === ACTIVITY_PART_KINDS.APPROVAL),
    ).toBe(true);
    expect(
      body.items.some(
        (item) =>
          item.kind === ACTIVITY_PART_KINDS.TOOL &&
          item.metadata?.family === TOOL_ACTIVITY_FAMILIES.SHELL &&
          item.metadata.command === "pnpm test",
      ),
    ).toBe(true);
  });

  it("resolves pending approvals through the approval endpoint and emits approval.resolved", async () => {
    const ctx = new MockDurableObjectState();
    const runtimeState = tagRuntimeStateSemantics(ctx, "do");
    const runRepo = new RunRepository(runtimeState);
    const eventRepo = new RunEventRepository(runtimeState);
    const runId = "run_123e4567e89b42d3a456426614174333";
    const run = new Run(runId, "session-1", "RUNNING", "coding", {
      agentType: "coding",
      prompt: "commit changes",
      sessionId: "session-1",
    });
    await runRepo.create(run);

    const approvalStore = new PermissionApprovalStore(runtimeState, runId);
    await approvalStore.setPendingRequest({
      requestId: "req-1",
      runId,
      origin: "agent",
      category: "git_mutation",
      title: "Commit changes",
      reason: "Git mutation actions can change repository history.",
      actionFingerprint: "git:commit",
      availableDecisions: ["allow_once", "deny"],
      createdAt: "2026-03-24T10:00:00.000Z",
    });

    const handler = new RunEngineRequestHandler(
      ctx as unknown as DurableObjectState,
      {} as Env,
      runImmediately,
      undefined,
      { canonicalEventSink: createNoopCanonicalEventSink() },
    );

    const response = await handler.handleApprovalRequest(
      new Request("https://brain.local/approval", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          runId,
          requestId: "req-1",
          decision: "allow_once",
        }),
      }),
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      status: string;
      decision: string;
      pendingApproval: unknown;
    };
    expect(body.status).toBe("approved");
    expect(body.decision).toBe("allow_once");
    expect(body.pendingApproval).toBeNull();

    const events = await eventRepo.getByRun(runId);
    expect(
      events.some(
        (event) =>
          event.type === RUN_EVENT_TYPES.APPROVAL_RESOLVED &&
          event.payload.requestId === "req-1",
      ),
    ).toBe(true);
  });

  it("returns conflict when resolving approval without a matching pending request", async () => {
    const ctx = new MockDurableObjectState();
    const runtimeState = tagRuntimeStateSemantics(ctx, "do");
    const runRepo = new RunRepository(runtimeState);
    const runId = "run_123e4567e89b42d3a456426614174334";
    await runRepo.create(
      new Run(runId, "session-1", "RUNNING", "coding", {
        agentType: "coding",
        prompt: "commit changes",
        sessionId: "session-1",
      }),
    );

    const handler = new RunEngineRequestHandler(
      ctx as unknown as DurableObjectState,
      {} as Env,
      runImmediately,
      undefined,
      { canonicalEventSink: createNoopCanonicalEventSink() },
    );

    const response = await handler.handleApprovalRequest(
      new Request("https://brain.local/approval", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          runId,
          requestId: "missing",
          decision: "deny",
        }),
      }),
    );

    expect(response.status).toBe(409);
    const eventRepo = new RunEventRepository(runtimeState);
    const events = await eventRepo.getByRun(runId);
    expect(
      events.some(
        (event) =>
          event.type === RUN_EVENT_TYPES.RUN_PROGRESS &&
          event.payload.label === "Approval decision ignored",
      ),
    ).toBe(true);
  });

  it("delivers a lifecycle approval through the active runtime once and replays that event on retry", async () => {
    const ctx = new MockDurableObjectState();
    const runtimeState = tagRuntimeStateSemantics(ctx, "do");
    const runRepo = new RunRepository(runtimeState);
    const runId = "run_123e4567e89b42d3a456426614174336";
    const turnId = "trn_123456";
    const approvalId = "appr_123456";
    await runRepo.create(
      new Run(runId, "session-1", "RUNNING", "coding", {
        agentType: "coding",
        prompt: "run tests",
        sessionId: "session-1",
      }),
    );
    await ctx.storage.put("turnToRunMap", { [turnId]: runId });
    const approvals = new PermissionApprovalStore(runtimeState, runId);
    await approvals.setPendingRequest({
      requestId: approvalId,
      runId,
      origin: "agent",
      category: "shell_command",
      title: "Run tests",
      reason: "Shell command can mutate state.",
      actionFingerprint: "shell:pnpm test",
      availableDecisions: ["allow_once", "deny", "abort"],
      createdAt: "2026-01-01T00:00:00.000Z",
    });

    const events: Array<Record<string, unknown>> = [];
    const lifecycleEventStore = {
      replay: vi.fn(async () => ({
        events,
        nextSequence: null,
      })),
    } as unknown as LifecycleEventStore;
    const approvalRegistry = new InMemoryRunApprovalResolutionRegistry();
    const resolve = vi.fn(async () => {
      await expect(
        approvals.getResolvedDecision(approvalId),
      ).resolves.toBeNull();
      await expect(approvals.getPendingRequest()).resolves.toMatchObject({
        requestId: approvalId,
      });
      events.push({
        type: "approval.decided",
        approvalId,
        payload: { status: "approved" },
      });
    });
    approvalRegistry.register(TurnIdSchema.parse(turnId), resolve);
    const handler = new RunEngineRequestHandler(
      ctx as unknown as DurableObjectState,
      {} as Env,
      runImmediately,
      undefined,
      { lifecycleEventStore, approvalResolutionRegistry: approvalRegistry },
    );
    const submit = (decision: "approved" | "denied") =>
      handler.handleLifecycleApprovalRequest(
        new Request("https://brain.local/lifecycle-approval", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ turnId, approvalId, decision }),
        }),
      );

    const first = await submit("approved");
    expect(first.status).toBe(200);
    await expect(first.json()).resolves.toMatchObject({
      type: "approval.decided",
      approvalId,
    });
    expect(resolve).toHaveBeenCalledTimes(1);

    const retry = await submit("approved");
    expect(retry.status).toBe(200);
    expect(resolve).toHaveBeenCalledTimes(1);

    const conflict = await submit("denied");
    expect(conflict.status).toBe(409);
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it("accepts a matching-in-chat grant only for the canonical option and current workspace", async () => {
    const ctx = new MockDurableObjectState();
    const runtimeState = tagRuntimeStateSemantics(ctx, "do");
    const runRepo = new RunRepository(runtimeState);
    const runId = "run_123e4567e89b42d3a456426614174338";
    const turnId = "trn_123458";
    const approvalId = "appr_123458";
    const workspaceId = "00000000-0000-4000-8000-000000000001";
    await runRepo.create(
      new Run(runId, "session-1", "RUNNING", "coding", {
        agentType: "coding",
        prompt: "commit changes",
        sessionId: "session-1",
      }),
    );
    await ctx.storage.put("turnToRunMap", { [turnId]: runId });
    await ctx.storage.put("turnRuntimeIdentities", {
      [turnId]: {
        runId,
        workspaceId,
        sessionId: "session-1",
        threadId: "thr_123456",
        turnId,
        runAttemptId: "attempt_123456",
      },
    });
    const approvals = new PermissionApprovalStore(runtimeState, runId);
    await approvals.setPendingRequest({
      requestId: approvalId,
      runId,
      origin: "agent",
      category: "shell_command",
      title: "Commit changes",
      reason: "Shell command can mutate state.",
      actionFingerprint: "shell:git commit",
      availableDecisions: ["allow_once", "deny"],
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    const requested = {
      type: "approval.requested",
      approvalId,
      payload: {
        options: [{ id: "allow_matching_in_chat" }],
        metadata: {
          grantMatcherKey: "tool:git_commit",
          grantWorkspaceId: workspaceIdFromExternalId(workspaceId),
        },
      },
    };
    const events: Array<Record<string, unknown>> = [requested];
    const lifecycleEventStore = {
      replay: vi.fn(
        async ({ afterSequence }: { afterSequence: number | null }) => ({
          events: events.slice(afterSequence ?? 0),
          nextSequence: events.length || null,
        }),
      ),
    } as unknown as LifecycleEventStore;
    const approvalRegistry = new InMemoryRunApprovalResolutionRegistry();
    const resolve = vi.fn(async (_id, resolution) => {
      events.push({
        type: "approval.decided",
        approvalId,
        payload: {
          status: resolution.decision,
          grantScope: resolution.grantScope,
        },
      });
    });
    approvalRegistry.register(TurnIdSchema.parse(turnId), resolve);
    const handler = new RunEngineRequestHandler(
      ctx as unknown as DurableObjectState,
      {} as Env,
      runImmediately,
      undefined,
      { lifecycleEventStore, approvalResolutionRegistry: approvalRegistry },
    );
    const submit = (grantScope: "matching_in_chat" | "once") =>
      handler.handleLifecycleApprovalRequest(
        new Request("https://brain.local/lifecycle-approval", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            turnId,
            approvalId,
            decision: "approved",
            grantScope,
          }),
        }),
      );

    requested.payload.options = [];
    expect((await submit("matching_in_chat")).status).toBe(409);
    expect(resolve).not.toHaveBeenCalled();

    requested.payload.options = [{ id: "allow_matching_in_chat" }];
    requested.payload.metadata.grantWorkspaceId = workspaceIdFromExternalId(
      "00000000-0000-4000-8000-000000000002",
    );
    expect((await submit("matching_in_chat")).status).toBe(409);
    expect(resolve).not.toHaveBeenCalled();

    requested.payload.metadata.grantWorkspaceId =
      workspaceIdFromExternalId(workspaceId);
    const first = await submit("matching_in_chat");
    expect(first.status).toBe(200);
    const retryWithDifferentScope = await submit("once");
    expect(retryWithDifferentScope.status).toBe(409);
    expect(approvalRegistry.has(TurnIdSchema.parse(turnId))).toBe(true);
  });

  it("fails closed without retaining a permission decision when the active approval resolver disappears", async () => {
    const ctx = new MockDurableObjectState();
    const runtimeState = tagRuntimeStateSemantics(ctx, "do");
    const runRepo = new RunRepository(runtimeState);
    const runId = "run_123e4567e89b42d3a456426614174337";
    const turnId = "trn_123457";
    const approvalId = "appr_123457";
    await runRepo.create(
      new Run(runId, "session-1", "RUNNING", "coding", {
        agentType: "coding",
        prompt: "run tests",
        sessionId: "session-1",
      }),
    );
    await ctx.storage.put("turnToRunMap", { [turnId]: runId });
    const approvals = new PermissionApprovalStore(runtimeState, runId);
    await approvals.setPendingRequest({
      requestId: approvalId,
      runId,
      origin: "agent",
      category: "shell_command",
      title: "Run tests",
      reason: "Shell command can mutate state.",
      actionFingerprint: "shell:pnpm test",
      availableDecisions: ["allow_once", "deny"],
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    const disappearingRegistry: RunApprovalResolutionRegistry = {
      register() {},
      has: () => true,
      resolve: async () => false,
      unregister() {},
    };
    const handler = new RunEngineRequestHandler(
      ctx as unknown as DurableObjectState,
      {} as Env,
      runImmediately,
      undefined,
      {
        lifecycleEventStore: {
          replay: async () => ({ events: [], nextSequence: null }),
        } as unknown as LifecycleEventStore,
        approvalResolutionRegistry: disappearingRegistry,
      },
    );

    const response = await handler.handleLifecycleApprovalRequest(
      new Request("https://brain.local/lifecycle-approval", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          turnId,
          approvalId,
          decision: "approved",
        }),
      }),
    );

    expect(response.status).toBe(409);
    await expect(approvals.getResolvedDecision(approvalId)).resolves.toBeNull();
    await expect(approvals.isActionAllowed("shell:pnpm test")).resolves.toBe(
      false,
    );
  });

  it("keeps approval error mapping when progress telemetry fails", async () => {
    const ctx = new MockDurableObjectState();
    const runtimeState = tagRuntimeStateSemantics(ctx, "do");
    const runRepo = new RunRepository(runtimeState);
    const runId = "run_123e4567e89b42d3a456426614174335";
    await runRepo.create(
      new Run(runId, "session-1", "RUNNING", "coding", {
        agentType: "coding",
        prompt: "commit changes",
        sessionId: "session-1",
      }),
    );

    const recordRunProgressSpy = vi
      .spyOn(RunEventRecorder.prototype, "recordRunProgress")
      .mockRejectedValueOnce(new Error("event persistence unavailable"));
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    try {
      const handler = new RunEngineRequestHandler(
        ctx as unknown as DurableObjectState,
        {} as Env,
        runImmediately,
      );

      const response = await handler.handleApprovalRequest(
        new Request("https://brain.local/approval", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            runId,
            requestId: "missing",
            decision: "deny",
          }),
        }),
      );

      expect(response.status).toBe(409);
      const body = (await response.json()) as { error: string };
      expect(body.error).toContain("No pending approval request");
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          "[run/approval] failed to record ignored approval decision:",
        ),
      );
    } finally {
      recordRunProgressSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });
});

async function assertOriginalProviderDrain(outcome: "fulfilled" | "rejected", failure?: "release" | "ack" | "prepare" | "prepare_closed" | "unretained" | "handoff" | "handoff_lost" | "legacy",
  harnessMode: "platform_owned" | "delegated" = "platform_owned", bindingKind: "valid" | "missing" | "foreign" | "defaults" | "workspace_alias" | "canonical_alias" | "selection_conflict" | "runtime_override" = "valid") {
  const ctx = new MockDurableObjectState();
  const scope = RunInterruptIdentitySchema.parse({
    runId: "run_123e4567e89b42d3a456426614174212",
    workspaceId: "123e4567-e89b-42d3-a456-426614174111",
    sessionId: "session-1", threadId: "thr_123456", turnId: "trn_123456",
    runAttemptId: "attempt_123456",
  });
  const bindingScope = { ...scope, userId: "user-1" };
  const binding = bindingKind === "missing" ? null : {
    v: 1, kind: "byok", providerId: "openai", modelId: "gpt-4o-mini",
    scope: bindingKind === "foreign" ? { ...bindingScope, turnId: "trn_foreign01" } : bindingScope,
    credential: { connectionId: "123e4567-e89b-42d3-a456-426614174222", userId: "user-1",
      providerId: "openai", ownerGeneration: 1, tokenMaterialVersion: 1 },
  };
  await ctx.storage.put("turnToRunMap", { [scope.turnId]: scope.runId });
  await ctx.storage.put("turnRuntimeIdentities", { [scope.turnId]: bindingKind === "canonical_alias" ? { ...scope, workspaceId: workspaceIdFromExternalId(scope.workspaceId) } : scope });
  let settleOriginal!: (value: never) => void;
  let rejectOriginal!: (reason: Error) => void;
  const original = new Promise<never>((resolve, reject) => {
    settleOriginal = resolve; rejectOriginal = reject;
  });
  const textProvider = vi.spyOn(AIService.prototype, "generateText").mockImplementation(() => original);
  const structuredProvider = vi.spyOn(AIService.prototype, "generateStructured").mockImplementation(() => original);
  const provider = outcome === "fulfilled" ? structuredProvider : textProvider;
  let checkoutSettled = false;
  const settle = vi.fn(async () => { checkoutSettled = true; });
  const retainForRecovery = vi.fn();
  const release = vi.fn(async () => {
    if (failure === "release") throw new Error("Physical release is unresolved");
  });
  const prepare = executionResources.prepareRuntimeExecutionResources;
  let resourceIdentityWorkspace: string | undefined;
  const resources = vi.spyOn(executionResources, "prepareRuntimeExecutionResources").mockImplementation(async (...args) => {
    if (failure === "prepare_closed") {
      args[4]?.({ kind: "no_exposure" });
      throw new Error("Preparation failed before exposure");
    }
    if (failure === "prepare") throw new Error("Preparation closure has no receipt");
    // The public bootstrap DTO remains UUID-only. Exercise the private resource
    // boundary's canonical alias separately from that HTTP serialization contract.
    const resourcePayload = ["canonical_alias", "workspace_alias"].includes(bindingKind)
      ? { ...args[2], identity: { ...args[2].identity!, workspaceId: workspaceIdFromExternalId(args[2].identity!.workspaceId) } }
      : args[2];
    resourceIdentityWorkspace = resourcePayload.identity?.workspaceId;
    return { ...await prepare(args[0], args[1], resourcePayload, args[3], args[4]),
      checkoutLifecycle: { get isSettled() { return checkoutSettled; }, settle, release, retainForRecovery } as unknown as NonNullable<Awaited<ReturnType<typeof prepare>>["checkoutLifecycle"]> };
  });
  const quotaClaims: Record<string, unknown>[] = [];
  let lockHeld = false;
  const lock: RunEngineRequestLock = Object.assign(async <T>(_run: string, operation: () => Promise<T>) => {
    lockHeld = true;
    try { return await operation(); } finally { lockHeld = false; }
  }, { hasQueuedOrActiveRun: () => lockHeld });
  const registry = new InMemoryRunInterruptRegistry();
  const interrupt = vi.spyOn(RuntimeKernelNativeRunner.prototype, "interrupt").mockResolvedValue(undefined);
  let responseBody: ReadableStreamDefaultController<Uint8Array> | undefined;
  let responseBodyReading = false;
  let observerReady!: () => void;
  const observer = new Promise<void>(resolve => { observerReady = resolve; });
  const runner = vi.spyOn(RuntimeKernelNativeRunner.prototype, "execute").mockImplementation(async runtimeInput => {
    expect(runtimeInput.input.providerId).toBe("openai");
    expect(runtimeInput.input.modelId).toBe("gpt-4o-mini");
    expect(runtimeInput.input.runtimeModelId).toBe("gpt-4o-mini");
    expect(runtimeInput.input).toBe(resources.mock.calls[0]![2].input);
    expect(resources.mock.calls[0]![3]?.scope.workspaceId).toBe(scope.workspaceId);
    if (bindingKind === "canonical_alias") {
      expect(resourceIdentityWorkspace).toBe(workspaceIdFromExternalId(scope.workspaceId));
      expect(resources.mock.calls[0]![2].identity?.workspaceId).toBe(scope.workspaceId);
    }
    const dependencies = await resources.mock.results[0]!.value;
    const request = {
      context: { runId: scope.runId, sessionId: scope.sessionId, agentType: "planner", phase: "planning" as const },
      providerId: "openai", model: "gpt-4o-mini", timeoutMs: 5,
      messages: [{ role: "user" as const, content: "inspect" }],
    };
    const gateway = dependencies.runEngineDeps.llmGateway!;
    await expect(outcome === "fulfilled"
      ? gateway.generateStructured({ ...request, schema: z.object({ ok: z.boolean() }) })
      : gateway.generateText(request)).rejects.toMatchObject({ name: "LLMTimeoutError" });
    observerReady();
    if (outcome === "rejected") throw new Error("observer stopped after timeout");
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) { responseBody = controller; },
      pull() { responseBodyReading = true; },
    }, { highWaterMark: 0 }));
  });
  const listSessions = vi.fn(async () => ({ sessions: [{ id: scope.sessionId, workspaceId: scope.workspaceId, repository: null }] }));
  let executionState: "pending" | "running" = "pending";
  const admission = () => ({
    ...bindingScope, nativeProviderBinding: binding, clientMessageId: "client-1", state: "admitted", executionState,
    revisionOfTurnId: null, continuationOfTurnId: null, originalPromptId: null, continuationTerminalSequence: null,
    requestFingerprint: null, admissionOrder: 1, createdAt: "2026-11-14T00:00:00Z", admittedAt: "2026-11-14T00:00:00Z",
  });
  const startSnapshot = {
    turnId: scope.turnId, snapshotKey: scope.turnId, treeId: "a".repeat(40), headSha: "b".repeat(40),
    phase: "start", capturedAt: "2026-11-14T00:00:00Z",
  };
  const terminalSnapshot = { ...startSnapshot, phase: "terminal", capturedAt: "2026-11-14T00:00:01Z" };
  const canonicalEvents = [
    { type: "turn.queued", payload: {} },
    { type: "turn.started", payload: {} },
    { type: "run_attempt.started", payload: { executionCapability: "repository" } },
    { type: "workspace.snapshot_captured", payload: { snapshot: { snapshot: startSnapshot,
      artifact: { phase: "start", headSha: startSnapshot.headSha } } } },
    { type: "workspace.snapshot_captured", payload: { snapshot: { snapshot: terminalSnapshot,
      artifact: { phase: "terminal", headSha: terminalSnapshot.headSha } } } },
    { type: "turn.diff_updated", payload: { diff: { turnId: scope.turnId, startSnapshot, terminalSnapshot, files: [], patch: "" } } },
    { type: "artifact.created", payload: { artifact: { files: [], patch: "" } } },
    outcome === "fulfilled"
      ? { type: "run_attempt.succeeded", payload: {} }
      : { type: "run_attempt.failed", payload: { failure: {
        code: "internal_error", message: "observer stopped after timeout", retryable: false, correlationId: "drain-fixture", details: null,
      } } },
    outcome === "fulfilled"
      ? { type: "turn.completed", payload: { outcome: { status: "completed" } } }
      : { type: "turn.failed", payload: { outcome: { status: "failed", failure: {
        code: "internal_error", message: "observer stopped after timeout", retryable: false, correlationId: "drain-fixture", details: null,
      } } } },
  ].map((event, index) => ({
    ...event, eventId: `evt_drainfixture${index + 1}`, threadId: scope.threadId,
    turnId: scope.turnId, runAttemptId: scope.runAttemptId, sequence: index + 1,
    idempotencyKey: `drain-fixture:${scope.turnId}:${index + 1}`,
    producer: { kind: "runtime_kernel", id: "runtime-kernel-native" }, schemaVersion: 1,
    createdAt: "2026-11-14T00:00:01Z",
  }));
  try {
    const handler = new RunEngineRequestHandler(ctx as unknown as DurableObjectState, {
      HYPERDRIVE: { connectionString: "postgres://fixture:fixture@127.0.0.1:1/fixture" },
      BYOK_CREDENTIAL_ENCRYPTION_KEY: "test-only-credential-encryption-key",
      RUN_ADMISSION_LIMITER: { idFromName: () => ({}), get: () => ({ fetch: async (_url: unknown, init?: RequestInit) => {
        quotaClaims.push(JSON.parse(String(init?.body)));
        if (failure === "handoff_lost") throw new Error("Runtime ownership response was lost");
        return Response.json({ claimed: failure !== "handoff" });
      } }) },
      AUTH_TRANSCRIPT_REPOSITORY: {
        listSessions,
        getCanonicalAssistantMessageId: async () => null,
      },
      AUTH_TURN_ADMISSION_REPOSITORY: {
        getByTurnId: async () => admission(),
        claimExecution: async () => { executionState = "running"; return { status: "claimed", admission: admission() }; },
        markRecoveryRequired: async () => false,
      },
    } as unknown as Env, lock, undefined, {
      interruptRegistry: registry,
      lifecycleEventStore: { replay: async () => ({ events: canonicalEvents, nextSequence: null }) } as unknown as LifecycleEventStore,
    });
    let handlerSettled = false;
    const retained: Promise<unknown>[] = [];
    const physicallySettled = vi.fn(async () => {
      expect(lockHeld).toBe(false);
      expect(release).toHaveBeenCalledTimes(failure === "prepare_closed" || bindingKind === "workspace_alias" ? 0 : 1);
    });
    let executionResponse: Response | undefined;
    const request = new Request("https://brain.local/execute", {
      method: "POST", body: JSON.stringify({
        ...scope, identity: bindingKind === "workspace_alias" ? { ...scope, workspaceId: "123e4567-e89b-42d3-a456-426614174999" } : scope, userId: "user-1", correlationId: "drain-fixture",
        admissionLease: { leaseId: `run-attempt:${scope.runAttemptId}`, ...(failure === "legacy" ? {} : { generation: "generation-fixture", created: true }) },
        input: { mode: "build", agentType: "coding", prompt: "inspect", sessionId: scope.sessionId,
          ...(bindingKind === "defaults" ? {} : { providerId: "openai", modelId: bindingKind === "selection_conflict" ? "gpt-4o" : "gpt-4o-mini" }), orchestratorBackend: "execution-engine-v1",
          executionBackend: "cloudflare_sandbox", harnessMode, authMode: "api_key",
          ...(bindingKind === "runtime_override" ? { runtimeModelId: "gpt-4o" } : {}) },
        messages: [{ role: "user", content: "inspect" }],
      }),
    });
    const acknowledgement = failure === "unretained" ? handler.handleExecuteRequest(request) : retainNativeAttempt({
      owner: { waitUntil: operation => { retained.push(operation); } },
      execute: async observer => {
        expect(retained).toHaveLength(1);
        const response = await handler.handleExecuteRequest(request, observer);
        executionResponse = response;
        handlerSettled = true;
        return response;
      },
      accepted: attempt => {
        expect(registry.hasActiveOwner(scope.turnId)).toBe(true);
        expect(Object.isFrozen(attempt.admission)).toBe(true);
        expect(attempt.admission).toMatchObject(scope);
        expect(quotaClaims).toHaveLength(1);
        expect(quotaClaims[0]).toMatchObject({ expectedGeneration: "generation-fixture", claimId: attempt.claimId });
        if (failure === "ack") throw new Error("ACK construction failed");
        return Response.json({ accepted: true }, { status: 202 });
      },
      settled: physicallySettled,
      reportError: error => { throw error; },
    });
    if (["missing", "foreign", "workspace_alias", "selection_conflict", "runtime_override"].includes(bindingKind)) {
      const rejected = await acknowledgement;
      await retained[0];
      expect((executionResponse ?? rejected).status).toBe(bindingKind === "workspace_alias" ? 409 : ["selection_conflict", "runtime_override"].includes(bindingKind) ? 400 : 500);
      expect(listSessions).not.toHaveBeenCalled();
      expect(provider).not.toHaveBeenCalled();
      expect(runner).not.toHaveBeenCalled();
      expect(settle).not.toHaveBeenCalled();
      expect(release).not.toHaveBeenCalled();
      expect(lockHeld).toBe(false);
      return;
    }
    if (["handoff", "handoff_lost", "legacy"].includes(failure ?? "")) {
      expect((await acknowledgement).status).toBe(failure === "handoff_lost" ? 500 : 409);
      await retained[0];
      expect(provider).not.toHaveBeenCalled();
      expect(runner).not.toHaveBeenCalled();
      expect(physicallySettled).not.toHaveBeenCalled();
      expect(quotaClaims).toHaveLength(failure === "legacy" ? 0 : 1);
      return;
    }
    if (failure === "unretained") {
      await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(1));
      await observer;
      settleOriginal({ ok: true } as never);
      const response = await acknowledgement;
      expect(response.bodyUsed).toBe(false);
      expect(responseBodyReading).toBe(false);
      expect(physicallySettled).not.toHaveBeenCalled();
      responseBody!.enqueue(new TextEncoder().encode("untouched stream"));
      responseBody!.close();
      expect(await response.text()).toBe("untouched stream");
      return;
    }
    if (failure === "ack") {
      await expect(acknowledgement).rejects.toThrow("ACK construction failed");
      await retained[0];
      expect(provider).not.toHaveBeenCalled();
      expect(physicallySettled).toHaveBeenCalledTimes(1);
      return;
    }
    const ack = await acknowledgement;
    expect(ack.status).toBe(202);
    if (failure === "prepare" || failure === "prepare_closed") {
      await retained[0];
      expect(provider).not.toHaveBeenCalled();
      expect(physicallySettled).toHaveBeenCalledTimes(failure === "prepare_closed" ? 1 : 0);
      return;
    }
    await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(1));
    // Await the runner observer (including the actual gateway timeout), not the raw request.
    await observer;
    expect(await registry.request(scope.turnId, "Stop")).toBe(true);
    expect(interrupt).toHaveBeenCalledTimes(1);
    expect(handlerSettled).toBe(false);
    expect(lockHeld).toBe(true);
    expect(registry.hasActiveOwner(scope.turnId)).toBe(true);
    expect(settle).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
    const owned = await resources.mock.results[0]!.value;
    await expect(owned.runEngineDeps.aiService!.generateText({ messages: [] })).rejects.toThrow("requests are closing");
    expect(provider).toHaveBeenCalledTimes(1);
    if (outcome === "fulfilled") settleOriginal({ ok: true } as never);
    else rejectOriginal(new Error("original SDK body failed later"));
    if (outcome === "fulfilled") {
      // Even after the SDK settles, the original response body is still owned.
      await vi.waitFor(() => expect(responseBodyReading).toBe(true));
      expect(handlerSettled).toBe(false);
      expect(lockHeld).toBe(true);
      expect(settle).not.toHaveBeenCalled();
      expect(release).not.toHaveBeenCalled();
      responseBody!.enqueue(new TextEncoder().encode("done"));
      responseBody!.close();
    }
    await retained[0];
    expect(executionResponse?.status).toBe(outcome === "fulfilled" && failure !== "release" ? 200 : 500);
    expect(physicallySettled).toHaveBeenCalledTimes(0);
    expect(settle).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
    expect(lockHeld).toBe(false);
    expect(registry.hasActiveOwner(scope.turnId)).toBe(false);
  } finally {
    settleOriginal(undefined as never);
    runner.mockRestore(); interrupt.mockRestore(); resources.mockRestore();
    textProvider.mockRestore(); structuredProvider.mockRestore();
  }
}

const runImmediately: RunEngineRequestLock = Object.assign(
  async <T>(_runId: string, operation: () => Promise<T>) => await operation(),
  { hasQueuedOrActiveRun: () => false },
);

const durableThreadsBySession = new Map<string, string>();
const durableTurnsByClientMessage = new Map<string, string>();
const durableAttemptsByClientMessage = new Map<string, string>();

function admittedIdentity(
  sessionId: string,
  clientMessageId: string,
  workspaceId: string,
  revisionOfTurnId?: string,
) {
  const suffix = (value: string) =>
    value
      .replace(/[^a-zA-Z0-9]/g, "")
      .toLowerCase()
      .padEnd(10, "x")
      .slice(0, 24);
  let threadId = durableThreadsBySession.get(sessionId);
  if (!threadId) {
    threadId = `thr_${suffix(sessionId)}`;
    durableThreadsBySession.set(sessionId, threadId);
  }
  let turnId = durableTurnsByClientMessage.get(clientMessageId);
  if (!turnId) {
    turnId = `trn_${suffix(clientMessageId)}`;
    durableTurnsByClientMessage.set(clientMessageId, turnId);
  }
  let runAttemptId = durableAttemptsByClientMessage.get(clientMessageId);
  if (!runAttemptId) {
    runAttemptId = `attempt_${suffix(clientMessageId)}`;
    durableAttemptsByClientMessage.set(clientMessageId, runAttemptId);
  }
  return {
    workspaceId,
    threadId,
    turnId,
    runAttemptId,
    ...(revisionOfTurnId ? { revisionOfTurnId } : {}),
  };
}

function createNoopCanonicalEventSink(): CanonicalRunEventSink {
  return {
    async persist() {
      return;
    },
  };
}

function interruptRequest(identity: {
  runId: string;
  workspaceId: string;
  sessionId: string;
  threadId: string;
  turnId: string;
  runAttemptId: string;
}): Request {
  return new Request("https://brain.local/interrupt", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...identity,
      reason: "User interrupted the turn.",
    }),
  });
}

class InMemoryStorage implements RuntimeStorage {
  private readonly values = new Map<string, unknown>();

  async get<T>(key: string): Promise<T | undefined> {
    return this.values.get(key) as T | undefined;
  }

  async put<T>(key: string, value: T): Promise<void> {
    this.values.set(key, value);
  }

  async delete(key: string | string[]): Promise<boolean | number> {
    if (Array.isArray(key)) {
      let deleted = 0;
      for (const entry of key) {
        if (this.values.delete(entry)) {
          deleted += 1;
        }
      }
      return deleted;
    }
    return this.values.delete(key);
  }

  async list<T>(options?: {
    prefix?: string;
    start?: string;
    end?: string;
    limit?: number;
  }): Promise<Map<string, T>> {
    const results = new Map<string, T>();

    for (const [key, value] of this.values.entries()) {
      if (options?.prefix && !key.startsWith(options.prefix)) {
        continue;
      }
      if (options?.start && key < options.start) {
        continue;
      }
      if (options?.end && key >= options.end) {
        continue;
      }

      results.set(key, value as T);
      if (options?.limit && results.size >= options.limit) {
        break;
      }
    }

    return results;
  }
}

class MockDurableObjectState implements RuntimeDurableObjectState {
  storage = new InMemoryStorage();

  async blockConcurrencyWhile<T>(operation: () => Promise<T>): Promise<T> {
    return operation();
  }
}
