import { createHash } from "node:crypto";
import type { OpenCodeEvent, SessionInboxUser } from "@opencode/client";
import type {
  HarnessControlCommand,
  HarnessObservationPayload,
} from "@repo/worker-protocol";
import { OpenCodeTransportError } from "./OpenCodeClient.js";

export type Steer = Extract<HarnessControlCommand, { kind: "steer" }>;
type Input = Pick<Steer["accepted"], "inputId" | "acceptedSequence">;
type Pending = Input & { digest: string; enqueued: boolean };

export function matchesText(
  item: Pick<SessionInboxUser, "delivery" | "payload">,
  digest: string,
) {
  const { text, files, skills, agents, metadata } = item.payload;
  return (
    item.delivery === "steer" &&
    !files?.length &&
    !skills?.length &&
    !agents?.length &&
    metadata === undefined &&
    textDigest(text) === digest
  );
}

export function textDigest(text: string) {
  return createHash("sha256").update(text, "utf16le").digest("hex");
}

/** Root inbox evidence for one foreground execution. HTTP admission alone is not application. */
export class OpenCodeSteering {
  private readonly pending = new Map<string, Pending>();
  private readonly delivered: Input[] = [];
  private readonly inputs = new Set<string>();
  private readonly commands = new Set<string>();
  private lastSequence = -1;
  private step = 0;
  private revision = 0;
  private promptDigest?: string;
  private active = false;
  private ended = false;

  recordPrompt(digest: string): void {
    this.promptDigest = digest;
  }

  assertOpen(control: Steer): void {
    if (
      !this.active ||
      this.ended ||
      this.inputs.size >= 1000 ||
      this.inputs.has(control.accepted.inputId) ||
      this.commands.has(control.commandId) ||
      control.accepted.acceptedSequence <= this.lastSequence
    )
      throw new OpenCodeTransportError("stale or duplicate steering", false);
  }

  record(id: string, control: Steer, digest: string): void {
    const { inputId, acceptedSequence } = control.accepted;
    this.inputs.add(inputId);
    this.commands.add(control.commandId);
    this.lastSequence = acceptedSequence;
    this.pending.set(id, {
      inputId,
      acceptedSequence,
      digest,
      enqueued: false,
    });
  }

  observe(
    event: OpenCodeEvent,
    promptId: string,
    stopping: boolean,
  ): HarnessObservationPayload[] {
    if (
      event.type.startsWith("session.") &&
      "durable" in event &&
      "sessionID" in event.data &&
      event.durable.aggregateID !== event.data.sessionID
    )
      throw new OpenCodeTransportError("root event identity", true);
    switch (event.type) {
      case "session.execution.started":
        this.active = true;
        break;
      case "session.execution.succeeded":
      case "session.execution.failed":
      case "session.execution.interrupted":
        this.ended = true;
        if (!stopping && (this.pending.size || this.delivered.length))
          throw new OpenCodeTransportError(
            "unapplied steering at terminal",
            true,
          );
        break;
      case "session.inbox.enqueued": {
        const { inboxID, item } = event.data;
        if (inboxID === promptId) {
          if (
            !this.promptDigest ||
            item.type !== "user" ||
            !matchesText(item, this.promptDigest)
          )
            throw new OpenCodeTransportError("unbound initial input", true);
          this.promptDigest = undefined;
          break;
        }
        const input = this.pending.get(inboxID);
        if (!input && item.type !== "user") break;
        if (
          !input ||
          input.enqueued ||
          item.type !== "user" ||
          !matchesText(item, input.digest)
        )
          throw new OpenCodeTransportError("unbound native input", true);
        input.enqueued = true;
        break;
      }
      case "session.inbox.delivery.changed":
      case "session.inbox.cancelled":
        if (this.pending.has(event.data.inboxID) && !stopping)
          throw new OpenCodeTransportError("steering delivery changed", true);
        break;
      case "session.inbox.delivered": {
        const input = this.pending.get(event.data.inboxID);
        if (!input) break;
        if (!input.enqueued)
          throw new OpenCodeTransportError("missing steering admission", true);
        this.pending.delete(event.data.inboxID);
        this.delivered.push(input);
        break;
      }
      case "session.step.started":
        this.step++;
        return this.delivered
          .splice(0)
          .map(({ inputId, acceptedSequence }) => ({
            kind: "thread_input_applied",
            input: {
              inputId,
              acceptedSequence,
              modelStep: this.step,
              contextRevision: ++this.revision,
            },
          }));
    }
    return [];
  }
}
