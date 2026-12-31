import {
  EnqueueThreadInputCommandSchema,
  ResumeTurnCommandSchema,
  SteerTurnCommandSchema,
  ThreadInputConfigurationSchema,
  type ChatRequestBody,
  type ThreadInputConfiguration,
} from "@repo/platform-protocol";
import type { LifecycleProjection } from "../workflow/conversation-lifecycle-projection.js";
import type { ConversationScope } from "./conversation-scope.js";
import type {
  EnqueueThreadInputCommand,
  ResumeTurnCommand,
  SteerTurnCommand,
} from "./conversation-input-types.js";
import type { PlatformClient } from "./types.js";

type FollowUpCommand = EnqueueThreadInputCommand | SteerTurnCommand;
type InputClient = Pick<
  PlatformClient,
  "enqueueThreadInput" | "steerTurn" | "resumeTurn"
>;

/** Translate shared composer modes at the existing thread-input protocol boundary. */
export function createChatThreadInputConfiguration(input: Pick<ChatRequestBody,
  "mode" | "providerId" | "modelId" | "productMode" | "reasoningEffort" | "proactiveDelegation" | "shareParentHistory" | "harnessId"
>): ThreadInputConfiguration {
  return ThreadInputConfigurationSchema.parse({
    ...input,
    mode: input.mode === "build" ? "auto_edit" : input.mode,
  });
}

/**
 * Fingerprint the user's draft selections, excluding device preferences.
 * The retained SDK command owns the full configuration until its receipt matches.
 */
export function threadInputRetryConfiguration(configuration: ThreadInputConfiguration) {
  const identity = { ...configuration };
  delete identity.proactiveDelegation;
  delete identity.shareParentHistory;
  return identity;
}

/** Reconnection may show an older terminal while a new attempt is loading.
 * Offer Resume only for the current attempt and its own saved snapshot. */
export function canResumeConversationTurn(
  projection: LifecycleProjection | null | undefined,
  scope: ConversationScope | null | undefined,
): boolean {
  return Boolean(scope && projection?.terminal?.state === "interrupted" &&
    !projection.recovery && projection.lastSequence > 0 &&
    projection.turnId === scope.turnId && projection.runtimeAttempt?.threadId === scope.threadId &&
    projection.runtimeAttempt.runAttemptId === scope.runAttemptId &&
    (projection.executionCapability === "conversation" ||
      (projection.workspaceSnapshotState === "captured" && projection.resumeSnapshotAvailable === true)));
}

/** One conversation binding's retained commands; never a global product store. */
export function createConversationInputCommands() {
  const deliveries = new Map<string, FollowUpCommand>();
  let resume: { fingerprint: string; command: ResumeTurnCommand } | null = null;

  return {
    async submitFollowUp(client: InputClient, input: {
      fingerprint: string;
      scope: ConversationScope;
      delivery: "queue" | "steer";
      content: EnqueueThreadInputCommand["content"];
      configuration: ThreadInputConfiguration;
    }) {
      let command = deliveries.get(input.fingerprint);
      if (!command) {
        const identity = {
          clientInputId: crypto.randomUUID(),
          threadId: input.scope.threadId,
          workspaceId: input.scope.workspaceId,
          content: input.content,
        };
        // Schema parsing captures independent content/configuration objects so
        // uncertain delivery retries cannot pick up later draft/image changes.
        command = input.delivery === "steer"
          ? SteerTurnCommandSchema.parse({
              ...identity,
              operation: "turn.steer",
              expectedTurnId: input.scope.turnId,
              expectedRunAttemptId: input.scope.runAttemptId,
            })
          : EnqueueThreadInputCommandSchema.parse({
              ...identity,
              operation: "thread.input.enqueue",
              configuration: input.configuration,
            });
        deliveries.set(input.fingerprint, command);
      }
      const receipt = command.operation === "turn.steer"
        ? await client.steerTurn(command)
        : await client.enqueueThreadInput(command);
      // A mismatched response leaves delivery uncertain. Keep the original
      // command so an explicit retry uses the same idempotency key.
      if (
        (receipt.status !== "conflict" && (command.operation === "turn.steer"
          ? !("targetTurnId" in receipt)
          : receipt.status !== "pending" && receipt.status !== "started")) ||
        ("clientInputId" in receipt && receipt.clientInputId !== command.clientInputId) ||
        (command.operation === "turn.steer" && "targetTurnId" in receipt &&
          (receipt.targetTurnId !== command.expectedTurnId ||
            receipt.targetRunAttemptId !== command.expectedRunAttemptId))
      ) {
        throw new Error("The follow-up receipt does not match this message. Refresh before retrying.");
      }
      if (deliveries.get(input.fingerprint) === command) deliveries.delete(input.fingerprint);
      return receipt;
    },

    async resumeInterruptedTurn(client: InputClient, input: {
      fingerprint: string;
      scope: ConversationScope;
      expectedTerminalSequence: number;
      configuration: ThreadInputConfiguration;
    }) {
      if (!resume || resume.fingerprint !== input.fingerprint) {
        resume = {
          fingerprint: input.fingerprint,
          command: ResumeTurnCommandSchema.parse({
            operation: "turn.resume",
            clientCommandId: crypto.randomUUID(),
            threadId: input.scope.threadId,
            workspaceId: input.scope.workspaceId,
            expectedTurnId: input.scope.turnId,
            expectedRunAttemptId: input.scope.runAttemptId,
            expectedTerminalSequence: input.expectedTerminalSequence,
            configuration: input.configuration,
          }),
        };
      }
      const retained = resume;
      const receipt = await client.resumeTurn(retained.command);
      if (receipt.status === "resumed" &&
          (receipt.clientCommandId !== retained.command.clientCommandId ||
           receipt.continuationOfTurnId !== retained.command.expectedTurnId ||
           receipt.turnId === retained.command.expectedTurnId ||
           receipt.runAttemptId === retained.command.expectedRunAttemptId ||
           (input.scope.originalPromptId && receipt.originalPromptId !== input.scope.originalPromptId))) {
        throw new Error("The resume receipt does not match this interrupted turn. Refresh saved status before retrying.");
      }
      if (resume === retained) resume = null;
      return receipt;
    },
  };
}
