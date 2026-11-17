import { describe, expect, it } from "vitest";
import {
  LifecycleEventSchema,
  TurnIdSchema,
  type LifecycleEvent,
} from "@repo/platform-protocol";
import {
  buildActiveWorkflowTrace,
  buildSegmentTitle,
  groupToolActivity,
} from "./tool-activity-grouping.js";
import {
  applyLifecycleEvent,
  createTurnWorkflowProjection,
  replayTurnWorkflowProjection,
} from "./turn-workflow-projection.js";

const TURN_ID = TurnIdSchema.parse("trn_workflow01");
const THREAD_ID = "thr_workflow01";
const ATTEMPT_ID = "attempt_workflow01";

describe("turn workflow projection", () => {
  it("projects visible provider commentary and display-safe reasoning deltas while filtering hidden reasoning", () => {
    const projection = replayTurnWorkflowProjection(TURN_ID, [
      event(1, "item.started", {
        itemId: "itm_commentary01",
        payload: { kind: "commentary" },
      }),
      event(2, "assistant_message.delta", {
        itemId: "itm_commentary01",
        payload: {
          phase: "commentary",
          delta: "I am checking the repository first.",
        },
      }),
      event(3, "item.started", {
        itemId: "itm_reasoning01",
        payload: { kind: "reasoning" },
      }),
      event(4, "reasoning.summary_delta", {
        itemId: "itm_reasoning01",
        payload: { delta: "Safe summary", displaySafe: true },
      }),
    ]);

    expect(projection.items).toMatchObject([
      {
        itemId: "itm_commentary01",
        kind: "commentary",
        text: "I am checking the repository first.",
      },
      { itemId: "itm_reasoning01", kind: "reasoning", text: "Safe summary" },
    ]);
    expect(projection.items[1]?.text).not.toContain("chain of thought");
  });

  it("preserves typed tool families and repeated ordered children", () => {
    const projection = replayTurnWorkflowProjection(TURN_ID, [
      toolStarted(1, "itm_read01", "toolcall_read01", "read", "Read README.md"),
      toolCompleted(2, "itm_read01", "toolcall_read01"),
      toolStarted(3, "itm_edit01", "toolcall_edit01", "read", "Edit README.md"),
      toolCompleted(4, "itm_edit01", "toolcall_edit01"),
    ]);

    const segments = groupToolActivity(projection.items);
    expect(projection.items.map((item) => item.toolFamily)).toEqual([
      "read",
      "read",
    ]);
    expect(projection.items.map((item) => item.kind)).toEqual([
      "tool_call",
      "tool_call",
    ]);
    expect(segments).toHaveLength(1);
    expect(segments[0]?.familyLabels).toEqual(["read"]);
    expect(segments[0]?.children.map((item) => item.itemId)).toEqual([
      "itm_read01",
      "itm_edit01",
    ]);
    expect(segments[0]?.children[0]?.detail).toBe("Read README.md");
    expect(buildSegmentTitle(segments[0]!)).toBe("read files");
  });

  it("does not duplicate a lifecycle item when the exact event is replayed twice", () => {
    const started = toolStarted(
      1,
      "itm_gitcall01",
      "toolcall_gitcall01",
      "git",
      "Git diff",
    );
    const delegationPayload = {
      delegationId: "dlg_workflow01",
      provider: "codex",
      providerChildId: "provider-child-01",
      title: "Check build requirements",
      status: "working",
      reportedModel: null,
    };
    const observed = event(2, "delegation.observed", { payload: delegationPayload });
    const modelReported = event(4, "delegation.observed", {
      payload: { ...delegationPayload, reportedModel: "child-model" },
    });
    const completed = event(5, "delegation.observed", {
      payload: { ...delegationPayload, status: "completed" },
    });

    const projection = replayTurnWorkflowProjection(TURN_ID, [
      started,
      started,
      observed,
      toolStarted(3, "itm_readnext01", "toolcall_readnext01", "read", "Read build spec"),
      modelReported,
      completed,
      observed,
    ]);

    expect(projection.items).toHaveLength(2);
    expect(projection.items[0]?.itemId).toBe("itm_gitcall01");
    expect(projection.items[0]?.sequence).toBe(1);
    expect(projection.delegations).toEqual([
      {
        ...delegationPayload,
        status: "completed",
        reportedModel: "child-model",
        firstSequence: 2,
        lastSequence: 5,
      },
    ]);
    const segments = groupToolActivity(projection.items, null, projection.delegations);
    expect(segments.map((segment) => segment.key)).toEqual([
      "segment:itm_gitcall01",
      "delegation:dlg_workflow01",
      "segment:itm_readnext01",
    ]);
    expect(buildActiveWorkflowTrace(segments).consumedSegmentKeys).toEqual([
      "segment:itm_readnext01",
    ]);
  });

  it("keeps distinct repeated Git tool calls auditable", () => {
    const projection = replayTurnWorkflowProjection(TURN_ID, [
      toolStarted(1, "itm_gitcall01", "toolcall_gitcall01", "git", "Git diff"),
      toolStarted(2, "itm_gitcall02", "toolcall_gitcall02", "git", "Git diff"),
    ]);

    const children = groupToolActivity(projection.items).flatMap(
      (segment) => segment.children,
    );

    expect(children.map((item) => item.itemId)).toEqual([
      "itm_gitcall01",
      "itm_gitcall02",
    ]);
  });

  it("does not synthesize item settlement from a terminal event", () => {
    const projection = applyLifecycleEvent(
      applyLifecycleEvent(
        createTurnWorkflowProjection(TURN_ID),
        toolStarted(
          1,
          "itm_read01",
          "toolcall_read01",
          "read",
          "Read README.md",
        ),
      ),
      event(2, "turn.interrupted", {
        payload: {
          outcome: { status: "interrupted", reason: "User stopped the turn." },
        },
      }),
    );

    const projectless = replayTurnWorkflowProjection(TURN_ID, [
      event(1, "run_attempt.started", { payload: { executionCapability: "conversation" } }),
      event(2, "turn.interrupted", { payload: { outcome: { status: "interrupted", reason: "Stopped" } } }),
    ]);
    expect(projectless.executionCapability).toBe("conversation");
    expect(projectless.terminal?.state).toBe("interrupted");
    expect(projectless.workspaceSnapshotState).toBe("unknown");

    expect(projection.phase).toBe("interrupted");
    expect(projection.terminal?.state).toBe("interrupted");
    expect(projection.items[0]).toMatchObject({
      itemId: "itm_read01",
      status: "active",
      completedAt: null,
    });
  });

  it("clears only the approval settled by a matching decision", () => {
    const requested = applyLifecycleEvent(
      createTurnWorkflowProjection(TURN_ID),
      event(1, "approval.requested", {
        itemId: "itm_approval01",
        approvalId: "appr_workflow01",
        payload: { question: "Run command?", options: ["Approve", "Deny"] },
      }),
    );
    const unrelated = applyLifecycleEvent(
      requested,
      event(2, "approval.decided", {
        itemId: "itm_approval02",
        approvalId: "appr_other001",
        payload: { status: "denied" },
      }),
    );
    const settled = applyLifecycleEvent(
      unrelated,
      event(3, "approval.decided", {
        itemId: "itm_approval01",
        approvalId: "appr_workflow01",
        payload: { status: "approved" },
      }),
    );

    expect(unrelated.pendingApproval?.approvalId).toBe("appr_workflow01");
    expect(unrelated.phase).toBe("waiting_for_approval");
    const wrongItem = applyLifecycleEvent(
      requested,
      event(4, "approval.decided", {
        itemId: "itm_approval02",
        approvalId: "appr_workflow01",
        payload: { status: "approved" },
      }),
    );
    expect(wrongItem.pendingApproval?.approvalId).toBe("appr_workflow01");
    expect(wrongItem.items[0]?.request?.state).toBe("pending");
    expect(settled.pendingApproval).toBeNull();
    expect(settled.phase).toBe("working");
  });

  it("preserves structured approval option identity and help text", () => {
    const projection = applyLifecycleEvent(
      createTurnWorkflowProjection(TURN_ID),
      event(1, "approval.requested", {
        itemId: "itm_approval01",
        approvalId: "appr_workflow01",
        payload: {
          question: "Run command?",
          options: [
            {
              id: "allow_matching_in_chat",
              label: "Always allow in this chat",
              description: "Reuse this approval in the current chat.",
            },
          ],
          metadata: {},
        },
      }),
    );

    expect(projection.pendingApproval?.options).toEqual([
      {
        id: "allow_matching_in_chat",
        label: "Always allow in this chat",
        description: "Reuse this approval in the current chat.",
      },
    ]);
  });

  it("keeps approval decisions in the matching request item and preserves the grant answer", () => {
    const events = [
      event(1, "item.started", {
        itemId: "itm_approval01",
        payload: { kind: "approval_request" },
      }),
      event(2, "approval.requested", {
        itemId: "itm_approval01",
        approvalId: "appr_workflow01",
        payload: { question: "Run command?" },
      }),
      toolStarted(3, "itm_read01", "toolcall_read01", "read", "README.md"),
      event(4, "approval.decided", {
        itemId: "itm_approval01",
        approvalId: "appr_workflow01",
        payload: { status: "approved", grantScope: "matching_in_chat" },
      }),
    ];
    const replayed = replayTurnWorkflowProjection(TURN_ID, events);
    const continued = events.reduce(
      applyLifecycleEvent,
      createTurnWorkflowProjection(TURN_ID),
    );

    expect(continued).toEqual(replayed);
    expect(replayed.phase).toBe("working");
    expect(replayed.pendingApproval).toBeNull();
    expect(replayed.items[0]).toMatchObject({
      kind: "approval_request",
      status: "completed",
      request: {
        requestId: "appr_workflow01",
        state: "approved",
        questions: [{ id: "appr_workflow01", question: "Run command?" }],
        answers: [
          {
            questionId: "appr_workflow01",
            value: "Accepted for matching actions in this chat",
          },
        ],
      },
    });
  });

  it("projects input questions and answers by question identity, then resolves only that request", () => {
    const events = [
      event(1, "user_input.requested", {
        itemId: "itm_input001",
        requestId: "request_input001",
        payload: {
          questions: [
            { id: "model", question: "Which model?" },
            { id: "reason", question: "Why?" },
          ],
        },
      }),
      event(2, "user_input.responded", {
        itemId: "itm_input001",
        requestId: "request_input001",
        payload: {
          response: {
            answers: {
              model: { answers: ["gpt-5", "gpt-4"] },
              reason: { answers: ["testing"] },
            },
          },
        },
      }),
      event(3, "request.resolved", {
        itemId: "itm_input001",
        requestId: "request_input001",
        payload: { status: "resolved" },
      }),
    ];
    const projection = replayTurnWorkflowProjection(TURN_ID, events);

    expect(projection.phase).toBe("working");
    expect(projection.items[0]).toMatchObject({
      kind: "user_input_request",
      status: "completed",
      request: {
        requestId: "request_input001",
        state: "answered",
        questions: [
          { id: "model", question: "Which model?" },
          { id: "reason", question: "Why?" },
        ],
        answers: [
          { questionId: "model", value: "gpt-5\ngpt-4" },
          { questionId: "reason", value: "testing" },
        ],
      },
    });
  });

  it("keeps pending requests waiting through tool events and cancels them on terminal settlement", () => {
    const pendingEvents = [
      event(1, "user_input.requested", {
        itemId: "itm_input001",
        requestId: "request_input001",
        payload: { prompt: "Choose a model." },
      }),
      toolStarted(2, "itm_read01", "toolcall_read01", "read", "README.md"),
    ];
    const waiting = replayTurnWorkflowProjection(TURN_ID, pendingEvents);
    expect(waiting.phase).toBe("waiting_for_user_input");
    expect(waiting.items[0]?.request).toMatchObject({
      requestId: "request_input001",
      state: "pending",
      questions: [{ id: "request_input001", question: "Choose a model." }],
    });

    const terminal = applyLifecycleEvent(
      waiting,
      event(3, "turn.interrupted", {
        payload: { outcome: { status: "interrupted", reason: "Stopped." } },
      }),
    );
    expect(terminal.phase).toBe("interrupted");
    expect(terminal.items[0]).toMatchObject({
      status: "interrupted",
      request: { state: "cancelled" },
    });
  });

  it("settles a matching input response even when it has no displayable answer", () => {
    const projection = replayTurnWorkflowProjection(TURN_ID, [
      event(1, "user_input.requested", {
        itemId: "itm_input001",
        requestId: "request_input001",
        payload: { prompt: "Optional details?" },
      }),
      event(2, "user_input.responded", {
        itemId: "itm_input001",
        requestId: "request_input001",
        payload: { value: "" },
      }),
    ]);

    expect(projection.phase).toBe("working");
    expect(projection.items[0]).toMatchObject({
      status: "completed",
      request: {
        requestId: "request_input001",
        state: "answered",
        answers: [],
      },
    });
  });

  it("does not let unrelated request resolutions clear another pending approval", () => {
    const requested = applyLifecycleEvent(
      createTurnWorkflowProjection(TURN_ID),
      event(1, "approval.requested", {
        itemId: "itm_approval01",
        approvalId: "appr_workflow01",
        payload: { question: "Run command?" },
      }),
    );
    const unrelated = applyLifecycleEvent(
      requested,
      event(2, "request.resolved", {
        itemId: "itm_unrelated01",
        requestId: "request_other001",
        payload: { status: "resolved" },
      }),
    );

    expect(unrelated.pendingApproval?.approvalId).toBe("appr_workflow01");
    expect(unrelated.phase).toBe("waiting_for_approval");

    const genericResolution = applyLifecycleEvent(
      requested,
      event(3, "request.resolved", {
        itemId: "itm_approval01",
        requestId: "appr_workflow01",
        payload: { status: "resolved" },
      }),
    );
    expect(genericResolution.pendingApproval?.approvalId).toBe(
      "appr_workflow01",
    );
    expect(genericResolution.items[0]?.request?.state).toBe("pending");
    expect(genericResolution.phase).toBe("waiting_for_approval");
  });

  it("projects the typed failure reason inside the canonical terminal", () => {
    const projection = applyLifecycleEvent(
      createTurnWorkflowProjection(TURN_ID),
      event(1, "turn.failed", {
        payload: {
          outcome: {
            status: "failed",
            failure: {
              code: "provider_unavailable",
              message: "OpenCode Zen route failed",
              retryable: true,
              correlationId: null,
              details: null,
            },
          },
        },
      }),
    );

    expect(projection.terminal).toMatchObject({
      state: "failed",
      content: "OpenCode Zen route failed",
      errorCode: "provider_unavailable",
    });
  });

  it("projects canonical file, diff and shell details for interactive renderers", () => {
    const projection = replayTurnWorkflowProjection(TURN_ID, [
      event(1, "tool_call.started", {
        itemId: "itm_edit01",
        toolCallId: "toolcall_edit01",
        payload: {
          display: {
            family: "edit",
            namespace: "apply_patch",
            title: "Edit file",
            inputSummary: "Edit src/Hero.tsx",
          },
          input: { path: "src/Hero.tsx" },
        },
      }),
      event(2, "tool_call.completed", {
        itemId: "itm_edit01",
        toolCallId: "toolcall_edit01",
        payload: {
          result: {
            content: "Applied patch.",
            metadata: {
              activity: {
                change: "created",
                filePath: "src/Hero.tsx",
                diffPreview: "-old\\n+new",
                additions: 1,
                deletions: 1,
              },
            },
          },
        },
      }),
      event(3, "tool_call.started", {
        itemId: "itm_shell01",
        toolCallId: "toolcall_shell01",
        payload: {
          display: {
            family: "shell",
            namespace: "bash",
            title: "Run command",
            inputSummary: "pnpm test",
          },
          input: { command: "pnpm test" },
        },
      }),
      event(4, "tool_call.completed", {
        itemId: "itm_shell01",
        toolCallId: "toolcall_shell01",
        payload: { result: { content: "2 tests passed" } },
      }),
    ]);

    expect(projection.items[0]).toMatchObject({
      toolName: "apply_patch",
      filePath: "src/Hero.tsx",
      diffPreview: "-old\\n+new",
      additions: 1,
      deletions: 1,
      editChange: "created",
    });
    expect(projection.items[1]).toMatchObject({
      toolName: "bash",
      command: "pnpm test",
      outputContent: "2 tests passed",
    });
  });

  it("coalesces repeated reads of one path and hides legacy multi_edit noise", () => {
    const projection = replayTurnWorkflowProjection(TURN_ID, [
      toolStarted(1, "itm_read01", "toolcall_read01", "read", "src/Footer.tsx"),
      event(2, "tool_call.completed", {
        itemId: "itm_read01",
        toolCallId: "toolcall_read01",
        payload: {
          result: {
            content:
              "[read_file] path=src/Footer.tsx offset=0 limit=200 returnedLines=2 totalLines=2 truncated=false\n1: one\n2: two",
          },
        },
      }),
      toolStarted(3, "itm_read02", "toolcall_read02", "read", "src/Footer.tsx"),
      event(4, "tool_call.completed", {
        itemId: "itm_read02",
        toolCallId: "toolcall_read02",
        payload: {
          result: {
            content:
              "[read_file] path=src/Footer.tsx offset=2 limit=200 returnedLines=0 totalLines=2 truncated=false\n",
          },
        },
      }),
      event(5, "tool_call.started", {
        itemId: "itm_multi01",
        toolCallId: "toolcall_multi01",
        payload: {
          display: {
            family: "edit",
            namespace: "multi_edit",
            title: "Multi Edit",
            inputSummary: "src/Footer.tsx",
          },
        },
      }),
    ]);

    const children = groupToolActivity(projection.items).flatMap(
      (segment) => segment.children,
    );
    expect(children).toHaveLength(1);
    expect(children[0]?.itemId).toBe("itm_read01");
    expect(children[0]?.outputContent).toContain("returnedLines=2");
  });

  it("enriches an edit row from the canonical turn diff when tool metadata has no patch", () => {
    const snapshot = {
      turnId: TURN_ID,
      snapshotKey: TURN_ID,
      treeId: "a".repeat(40),
      headSha: "b".repeat(40),
      phase: "start" as const,
      capturedAt: "2026-07-27T10:00:00.000Z",
    };
    const projection = replayTurnWorkflowProjection(TURN_ID, [
      event(1, "tool_call.started", {
        itemId: "itm_edit01",
        toolCallId: "toolcall_edit01",
        payload: {
          display: {
            family: "edit",
            namespace: "apply_patch",
            title: "Edit file",
            inputSummary: "Edit src/Hero.tsx",
          },
          input: { path: "src/Hero.tsx" },
        },
      }),
      event(2, "tool_call.completed", {
        itemId: "itm_edit01",
        toolCallId: "toolcall_edit01",
        payload: { result: { content: "Applied patch." } },
      }),
      event(3, "turn.diff_updated", {
        payload: {
          diff: {
            turnId: TURN_ID,
            startSnapshot: snapshot,
            terminalSnapshot: {
              ...snapshot,
              phase: "terminal",
              treeId: "c".repeat(40),
            },
            files: [
              {
                path: "src/Hero.tsx",
                status: "modified",
                additions: 1,
                deletions: 1,
                previousPath: null,
              },
            ],
            patch:
              "diff --git a/src/Hero.tsx b/src/Hero.tsx\\n--- a/src/Hero.tsx\\n+++ b/src/Hero.tsx\\n@@ -1 +1 @@\\n-old\\n+new",
          },
        },
      }),
    ]);

    const edit = groupToolActivity(
      projection.items,
      projection.turnDiff,
    ).flatMap((segment) => segment.children)[0];
    expect(edit).toMatchObject({
      filePath: "src/Hero.tsx",
      additions: 1,
      deletions: 1,
    });
    expect(edit?.diffPreview).toContain("-old");
    expect(edit?.diffPreview).toContain("+new");
  });

  it("uses explicit item settlement evidence before the interrupted terminal", () => {
    const projection = replayTurnWorkflowProjection(TURN_ID, [
      toolStarted(1, "itm_read01", "toolcall_read01", "read", "Read README.md"),
      event(2, "tool_call.interrupted", {
        itemId: "itm_read01",
        toolCallId: "toolcall_read01",
        payload: { reason: "User stopped the turn." },
      }),
      event(3, "item.interrupted", {
        itemId: "itm_read01",
        payload: { reason: "User stopped the turn." },
      }),
      event(4, "turn.interrupted", {
        payload: {
          outcome: { status: "interrupted", reason: "User stopped the turn." },
        },
      }),
    ]);

    expect(projection.items[0]).toMatchObject({
      itemId: "itm_read01",
      status: "interrupted",
      completedAt: "2026-07-27T10:00:03.000Z",
    });
  });

  it("keeps context, usage and compaction identical across replay and continuation", () => {
    const events = [
      event(1, "context_budget.updated", {
        payload: {
          snapshot: {
            providerId: "openai",
            modelId: "gpt-5",
            contextWindowLimit: 100,
            systemTokens: 10,
            conversationTokens: 50,
            toolDefinitionTokens: 5,
            attachmentTokens: null,
            repositoryContextTokens: null,
            reservedOutputTokens: 20,
            safetyReserveTokens: 10,
            effectiveInputBudget: 70,
            tokensUsed: 65,
            tokensRemaining: 5,
            utilizationPercent: 92.85,
            warningThresholdPercent: 70,
            automaticCompactionThresholdPercent: 80,
            measurementSource: "tokenizer",
          },
        },
      }),
      event(2, "usage.updated", {
        payload: {
          usage: {
            providerId: "openai",
            modelId: "gpt-5",
            inputTokens: 65,
            outputTokens: 8,
            cachedInputTokens: 10,
            reasoningTokens: 2,
            totalTokens: 73,
            currentTurnCost: 0.02,
            cumulativeThreadTokens: 73,
            cumulativeThreadCost: 0.02,
            currency: "USD",
            measurementSource: "provider",
          },
        },
      }),
      event(3, "context_compaction.requested", {
        itemId: "itm_context01",
        payload: {
          compactionId: "cmp_context01",
          itemId: "itm_context01",
          mode: "manual",
          phase: "requested",
          preservedContextReference: null,
          summary: null,
          error: null,
        },
      }),
      event(4, "context_compaction.completed", {
        itemId: "itm_context01",
        payload: {
          compactionId: "cmp_context01",
          itemId: "itm_context01",
          mode: "manual",
          phase: "compacted",
          preservedContextReference: "context:trn_workflow01:compacted",
          summary: "Preserved request.",
          error: null,
        },
      }),
    ];
    const full = replayTurnWorkflowProjection(TURN_ID, events);
    const incremental = events.reduce(
      applyLifecycleEvent,
      createTurnWorkflowProjection(TURN_ID),
    );
    expect(incremental).toEqual(full);
    expect(full.contextBudget?.tokensUsed).toBe(65);
    expect(full.usage?.cumulativeThreadTokens).toBe(73);
    expect(full.items.at(-1)).toMatchObject({
      kind: "context_compaction",
      compactionPhase: "compacted",
      status: "completed",
    });
    const compactionSegment = groupToolActivity(full.items).at(-1);
    expect(buildSegmentTitle(compactionSegment!)).toBe("compacted context");
  });
});

function toolStarted(
  sequence: number,
  itemId: string,
  toolCallId: string,
  family:
    | "read"
    | "search"
    | "shell"
    | "edit"
    | "git"
    | "web"
    | "image"
    | "skill"
    | "browser"
    | "mcp"
    | "dynamic"
    | "generic",
  detail: string,
): LifecycleEvent {
  return event(sequence, "tool_call.started", {
    itemId,
    toolCallId,
    payload: {
      display: {
        family,
        namespace: "filesystem",
        title: "Read File",
        inputSummary: detail,
      },
    },
  });
}

function toolCompleted(
  sequence: number,
  itemId: string,
  toolCallId: string,
): LifecycleEvent {
  return event(sequence, "tool_call.completed", {
    itemId,
    toolCallId,
    payload: { result: { ok: true } },
  });
}

function event(
  sequence: number,
  type: LifecycleEvent["type"],
  fields: Record<string, unknown>,
): LifecycleEvent {
  return LifecycleEventSchema.parse({
    eventId: `evt_workflow${sequence}`,
    threadId: THREAD_ID,
    turnId: TURN_ID,
    runAttemptId: ATTEMPT_ID,
    sequence,
    idempotencyKey: `${TURN_ID}:${sequence}:${type}`,
    producer: { kind: "runtime_kernel", id: "workflow-test" },
    schemaVersion: 1,
    createdAt: new Date(Date.UTC(2026, 6, 27, 10, 0, sequence)).toISOString(),
    type,
    ...fields,
  });
}
