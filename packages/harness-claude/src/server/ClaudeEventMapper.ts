import { ClaudeUsageReader } from "./ClaudeUsageReader.js";
import type { HarnessSelection } from "@repo/platform-protocol";
import { createHash } from "node:crypto";
import {
  ItemIdSchema,
  ToolCallIdSchema,
  JsonRecordSchema,
} from "@repo/platform-protocol";
import type {
  HarnessObservationPayload,
  HarnessSession,
} from "@repo/worker-protocol";
import type {
  SDKMessage,
  SDKResultMessage,
} from "@anthropic-ai/claude-agent-sdk";

function identity(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 40);
}

/** Translation only. The host journals returned observations; runtime decides lifecycle. */
export class ClaudeEventMapper {
  private readonly startedTools = new Map<string, string>();
  private readonly completedTools = new Set<string>();
  private readonly requestedTools = new Map<
    string,
    { readonly name: string; readonly input: unknown }
  >();
  private readonly messages = new Map<string, string>();
  private readonly usage: ClaudeUsageReader;
  private streamId?: string;
  private preview?: { itemId: ReturnType<typeof ItemIdSchema.parse>; text: string };
  private foregroundEnded = false;

  constructor(
    private readonly session: HarnessSession,
    selection: HarnessSelection,
  ) {
    this.usage = new ClaudeUsageReader(session, selection);
  }

  toolItem(toolUseId: string) {
    return this.item(`tool:${toolUseId}`);
  }

  private item(native: string) {
    return ItemIdSchema.parse(
      `itm_${identity(`${this.session.externalSessionId}:${native}`)}`,
    );
  }

  // Only root text is provisional. A following tool turns it into commentary.
  // The result replaces any remaining preview with a separate final answer.
  private appendText(id: string, text: string): HarnessObservationPayload[] {
    if (!text || (!this.preview && !text.trim())) return [];
    const preview = this.preview ??= { itemId: this.item(`preview:${id}`), text: "" };
    if (preview.text.length + text.length > 1_048_576)
      throw new Error("Claude preview limit exceeded");
    preview.text += text;
    return [{ kind: "assistant_text", itemId: preview.itemId, text, preview: true }];
  }

  private commentary(): HarnessObservationPayload[] {
    if (!this.preview || this.foregroundEnded) return [];
    const { itemId, text } = this.preview;
    this.preview = undefined;
    return [{ kind: "assistant_text", itemId, text }];
  }

  toolStarted(
    toolUseId: string,
    name: string,
    input: unknown,
  ): HarnessObservationPayload[] {
    const validatedInput = JsonRecordSchema.parse(input);
    const fingerprint = identity(
      JSON.stringify({ name, input: validatedInput }),
    );
    const previous = this.startedTools.get(toolUseId);
    if (previous !== undefined) {
      if (previous !== fingerprint)
        throw new Error("Claude tool identity payload changed");
      return [];
    }
    if (this.startedTools.size >= 4096)
      throw new Error("Claude tool observation limit exceeded");
    const observation: HarnessObservationPayload = {
      kind: "tool_started",
      itemId: this.item(`tool:${toolUseId}`),
      content: {
        toolCallId: ToolCallIdSchema.parse(
          `toolcall_${identity(`${this.session.runAttemptId}:${this.session.externalSessionId}:${toolUseId}`)}`,
        ),
        toolName: name,
        input: validatedInput,
      },
    };
    this.startedTools.set(toolUseId, fingerprint);
    return [...this.commentary(), observation];
  }

  map(message: SDKMessage, observedAt?: string): HarnessObservationPayload[] {
    if (message.session_id !== this.session.externalSessionId)
      throw new Error("Claude observation session changed");
    if (message.type === "result" || message.type === "rate_limit_event") {
      if (message.type === "result") this.foregroundEnded = true;
      const usage = this.usage.read(message, observedAt);
      return [
        ...usage.measurements.map((measurement) => ({
          kind: "activity_measurement" as const,
          measurement,
        })),
        ...usage.notifications.map((notification) => ({
          kind: "provider_limit" as const,
          notification,
        })),
      ];
    }
    if (message.type === "stream_event" && message.parent_tool_use_id === null && !this.foregroundEnded) {
      const { event } = message;
      if (event.type === "message_start") {
        this.streamId = event.message.id;
        return this.commentary();
      }
      if (event.type === "content_block_start" && event.content_block.type === "tool_use")
        return this.commentary();
      const text = event.type === "content_block_start" && event.content_block.type === "text"
        ? event.content_block.text
        : event.type === "content_block_delta" && event.delta.type === "text_delta"
          ? event.delta.text : "";
      if (!text || !("index" in event)) return [];
      if (!this.streamId) throw new Error("Claude delta has no response identity");
      return this.appendText(`${this.streamId}:${event.index}`, text);
    }
    if (message.type === "assistant") {
      if (message.error !== undefined) return [];
      const fingerprint = identity(JSON.stringify(message.message));
      const previous = this.messages.get(message.uuid);
      if (previous !== undefined) {
        if (previous !== fingerprint)
          throw new Error("Claude message identity payload changed");
        return [];
      }
      if (this.messages.size >= 4096)
        throw new Error("Claude message observation limit exceeded");
      this.messages.set(message.uuid, fingerprint);
      const observations: HarnessObservationPayload[] = [];
      for (const [index, block] of message.message.content.entries()) {
        if (block.type === "text" && block.text) {
          // SDK snapshots repeat streamed blocks. Keep snapshot-only responses
          // visible when a transport supplies no partial frames.
          const id = `${message.uuid}:${index}`;
          if (message.parent_tool_use_id !== null || this.foregroundEnded) {
            observations.push(...this.commentary(), {
              kind: "assistant_text", itemId: this.item(`assistant:${id}`), text: block.text,
            });
          } else if (this.streamId !== message.message.id) {
            observations.push(...this.appendText(id, block.text));
          }
        }
        // Tool starts come from mandatory PreToolUse with validated input. Retain
        // raw requests only to correlate failures denied by SDK validation before hooks.
        if (block.type === "tool_use") {
          observations.push(...this.commentary());
          if (this.requestedTools.size >= 4096)
            throw new Error("Claude pending tool limit exceeded");
          this.requestedTools.set(block.id, {
            name: block.name,
            input: block.input,
          });
        }
      }
      return observations;
    }
    if (message.type === "user" && Array.isArray(message.message.content)) {
      const observations: HarnessObservationPayload[] = [];
      for (const block of message.message.content) {
        if (
          block.type !== "tool_result" ||
          this.completedTools.has(block.tool_use_id)
        )
          continue;
        if (!this.startedTools.has(block.tool_use_id)) {
          const request = this.requestedTools.get(block.tool_use_id);
          if (!block.is_error || !request)
            throw new Error(
              "Claude successful tool result has no mandatory policy start",
            );
          observations.push(
            ...this.toolStarted(block.tool_use_id, request.name, request.input),
          );
        }
        this.requestedTools.delete(block.tool_use_id);
        if (block.is_error) {
          observations.push({
            kind: "tool_failed",
            itemId: this.item(`tool:${block.tool_use_id}`),
            failure: {
              code: "command_failed",
              message: "Claude reported a failed tool execution",
              retryable: false,
              correlationId: null,
              details: null,
            },
          });
          this.completedTools.add(block.tool_use_id);
          continue;
        }
        const output =
          typeof block.content === "string"
            ? block.content
            : JSON.stringify(block.content ?? []);
        observations.push({
          kind: "tool_completed",
          itemId: this.item(`tool:${block.tool_use_id}`),
          output,
        });
        this.completedTools.add(block.tool_use_id);
      }
      return observations;
    }
    return [];
  }

  /** Caller holds this evidence until child observations have drained. */
  terminal(
    message: SDKResultMessage,
    stopped: boolean,
    providerCompletedAt: string,
  ): HarnessObservationPayload {
    if (message.session_id !== this.session.externalSessionId)
      throw new Error("Claude terminal session changed");
    const failed = message.is_error || message.subtype !== "success";
    return {
      kind: "external_terminal",
      providerCompletedAt,
      status: stopped ? "interrupted" : failed ? "failed" : "completed",
      itemId: this.item(`result:${message.uuid}`),
      output: message.subtype === "success" && !failed ? message.result : "",
      error: failed
        ? {
            code: "provider_unavailable",
            message: "Claude execution did not complete successfully",
            retryable: false,
            correlationId: null,
            details: null,
          }
        : null,
    };
  }
}
