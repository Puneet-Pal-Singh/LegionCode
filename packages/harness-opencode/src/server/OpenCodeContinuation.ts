import { isDeepStrictEqual } from "node:util";
import { SessionTransfer } from "@opencode/schema/session-transfer";
import type { ModelRef, SessionCreateInput, SessionTransferData } from "@opencode/client";
import { Schema } from "effect";
import type { HarnessSession, HarnessStartCommand } from "@repo/worker-protocol";
import { OpenCodeTransportError, type OpenCodeClient } from "./OpenCodeClient.js";
import { sameNativePermissions } from "./OpenCodePermissionPolicy.js";

type Binding = {
  readonly instanceDirectory: string;
  readonly selection: HarnessStartCommand["selection"];
  readonly session: HarnessSession;
};

/** Only the host retains the native transfer, outside the fresh provider profile. */
export interface OpenCodeContinuation {
  load(binding: Binding): Promise<unknown>;
  save(binding: Binding, transcript: unknown): Promise<void>;
}

const valid = Schema.is(Schema.toEncoded(SessionTransfer.Data));

export function verifiedTransfer(
  value: unknown,
  sessionID: string,
  directory: string,
  model: ModelRef,
  permissions: NonNullable<SessionCreateInput["permissions"]>,
  promptId?: string,
): SessionTransferData {
  if (!valid(value)) throw new OpenCodeTransportError("session transfer schema", true);
  const { info, messages } = value;
  if (
    info.id !== sessionID || info.location.directory !== directory ||
    info.parentID !== undefined || info.fork !== undefined ||
    info.agent !== undefined || info.metadata !== undefined || info.revert !== undefined ||
    info.time.archived !== undefined || info.time.idle === undefined ||
    info.outcome !== "succeeded" ||
    !isDeepStrictEqual(info.model, model) ||
    !sameNativePermissions(permissions, info.permissions) ||
    !messages.some(message => message.type === "user" && (!promptId || message.id === promptId)) ||
    new Set(messages.map(message => message.id)).size !== messages.length ||
    !messages.some(message => message.type === "assistant" && message.time.completed !== undefined)
  ) throw new OpenCodeTransportError("session transfer binding", true);
  // The encoded Effect schema uses readonly arrays. The Promise SDK accepts
  // the same JSON wire representation with mutable arrays.
  return value as SessionTransferData;
}

export function exportSession(transport: OpenCodeClient, sessionID: string) {
  return transport.inspect("session.export", (api, signal) =>
    api.experimental.session.export({ sessionID }, { signal }));
}
