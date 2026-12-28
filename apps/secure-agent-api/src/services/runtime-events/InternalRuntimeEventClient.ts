import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  buildRuntimeEventSignatureBase,
  formatRuntimeEventSignature,
  INTERNAL_RUNTIME_EVENT_SIGNATURE_HEADER,
  INTERNAL_RUNTIME_EVENT_TIMESTAMP_HEADER,
  type InternalRuntimeEventRequest,
  type JsonValue,
} from "@repo/shared-types";

import type { ExecuteTaskRequest, ExecuteTaskResponse } from "../../schemas/http-api";

const BRAIN_RUNTIME_EVENT_URL = "https://internal/internal/runtime/events";

export interface InternalRuntimeEventClientConfig {
  brain: RuntimeEventTarget;
  secret: string;
  now?: () => number;
}

export interface RuntimeEventTarget {
  fetch(input: string, init?: RequestInit): Promise<Response>;
}

export interface RuntimeEventPublisher {
  publish(event: InternalRuntimeEventRequest): Promise<void>;
}

export class PlanProducerDenied extends Error {}

export class InternalRuntimeEventClient implements RuntimeEventPublisher {
  private readonly now: () => number;

  constructor(private readonly config: InternalRuntimeEventClientConfig) {
    this.now = config.now ?? (() => Date.now());
  }

  async confirmPlan(runId: string, requestId: string) {
    const rawBody = JSON.stringify({ runId, requestId });
    const timestamp = String(this.now());
    const response = await this.config.brain.fetch(BRAIN_RUNTIME_EVENT_URL, {
      method: "POST", redirect: "manual", body: rawBody,
      headers: {
        "Content-Type": "application/json", "X-Plan-Confirmation": "1",
        [INTERNAL_RUNTIME_EVENT_TIMESTAMP_HEADER]: timestamp,
        [INTERNAL_RUNTIME_EVENT_SIGNATURE_HEADER]: await signRuntimeEvent(this.config.secret, timestamp, rawBody),
      },
    });
    if (!response.redirected && response.status === 409) throw new PlanProducerDenied("Plan producer revoked");
    if (response.redirected || response.status !== 204 || response.headers.get("X-Plan-Confirmation") !== requestId)
      throw new Error("Plan producer unavailable");
  }

  async lookupPlan(event: InternalRuntimeEventRequest) {
    if (event.eventType !== "runtime.plan.prepared") throw new Error("Plan receipt required");
    await this.send(event, true);
  }

  async publish(event: InternalRuntimeEventRequest): Promise<void> {
    await this.send(event, false);
  }

  private async send(event: InternalRuntimeEventRequest, lookup: boolean) {
    const rawBody = JSON.stringify(lookup ? { lookup: event } : event);
    const timestamp = String(this.now());
    const signature = await signRuntimeEvent(
      this.config.secret,
      timestamp,
      rawBody,
    );
    const startedAt = Date.now();
    const response = await this.config.brain.fetch(BRAIN_RUNTIME_EVENT_URL, {
      method: "POST",
      ...(event.eventType === "runtime.plan.prepared" ? { redirect: "manual" as const } : {}),
      headers: {
        ...(lookup ? { "X-Plan-Receipt": "lookup" } : {}),
        "Content-Type": "application/json",
        [INTERNAL_RUNTIME_EVENT_TIMESTAMP_HEADER]: timestamp,
        [INTERNAL_RUNTIME_EVENT_SIGNATURE_HEADER]: signature,
      },
      body: rawBody,
    });

    if (event.eventType === "runtime.plan.prepared") {
      const inserted = response.status === 202 && !lookup;
      if (response.redirected || (!inserted && response.status !== 200) || !z.object({
        accepted: z.literal(true), inserted: z.literal(inserted), status: z.literal("processed"),
        eventId: z.string().min(1), receipt: z.unknown().refine(value => isDeepStrictEqual(value, event)),
      }).strict().safeParse(await response.json()).success)
        throw new Error("Saved Plan completion unconfirmed");
      return;
    }
    if (!response.ok) {
      console.error(
        `[runtime-event/client] eventType=${formatLogValue(event.eventType)} idempotencyKey=${formatLogValue(event.idempotencyKey)} runId=${formatLogValue(readPayloadString(event.payload, "runId") ?? "missing")} sessionId=${formatLogValue(readPayloadString(event.payload, "sessionId") ?? "missing")} status=failed httpStatus=${response.status} elapsedMs=${Date.now() - startedAt}`,
      );
      throw new Error(
        `Brain runtime event ingestion returned ${response.status}`,
      );
    }
  }
}

async function signRuntimeEvent(
  secret: string,
  timestamp: string,
  rawBody: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const payload = buildRuntimeEventSignatureBase(timestamp, rawBody);
  const digest = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(payload),
  );
  return formatRuntimeEventSignature(bytesToHex(new Uint8Array(digest)));
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function readPayloadString(
  payload: InternalRuntimeEventRequest["payload"],
  key: string,
): string | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return null;
  }
  const value = payload[key];
  return typeof value === "string" && value.trim() ? value : null;
}

function formatLogValue(value: string): string {
  if (/^[a-zA-Z0-9_./:@-]+$/.test(value)) return value;
  return JSON.stringify(value);
}

export function createRuntimeEventClient(env: { BRAIN?: RuntimeEventTarget; INTERNAL_RUNTIME_EVENT_SECRET?: string }): InternalRuntimeEventClient {
  const secret = env.INTERNAL_RUNTIME_EVENT_SECRET?.trim();
  if (!env.BRAIN || !secret) {
    throw new Error(
      "BRAIN binding and INTERNAL_RUNTIME_EVENT_SECRET are required for runtime event emission",
    );
  }

  return new InternalRuntimeEventClient({
    brain: env.BRAIN,
    secret,
  });
}

interface RuntimeTaskEventInput {
  eventType: "runtime.task.started" | "runtime.task.finished";
  session: { runId: string };
  sessionId: string;
  request: Pick<ExecuteTaskRequest, "taskId" | "action" | "retryable">;
  result?: Pick<ExecuteTaskResponse, "status" | "metrics" | "error">;
}

export async function publishTaskEvent(
  publisher: RuntimeEventPublisher | undefined,
  input: RuntimeTaskEventInput,
): Promise<void> {
  if (!publisher) {
    return;
  }

  await publisher.publish({
    source: "secure-agent-api",
    eventType: input.eventType,
    idempotencyKey: buildTaskEventIdempotencyKey(input),
    payloadSchemaVersion: 1,
    payload: buildTaskEventPayload(input),
  });
}

export function buildTaskEventIdempotencyKey(input: RuntimeTaskEventInput): string {
  return [
    input.session.runId,
    input.sessionId,
    input.request.taskId,
    input.eventType,
  ].join(":");
}

function buildTaskEventPayload(input: RuntimeTaskEventInput): JsonValue {
  const payload: Record<string, JsonValue> = {
    runId: input.session.runId,
    sessionId: input.sessionId,
    taskId: input.request.taskId,
    action: input.request.action,
    status: input.result?.status ?? "started",
    retryable: input.request.retryable ?? false,
  };

  if (input.result?.metrics) {
    payload.metrics = {
      duration: input.result.metrics.duration,
      memoryUsed: input.result.metrics.memoryUsed ?? null,
    };
  }

  if (input.result?.error) {
    payload.error = {
      code: input.result.error.code,
      message: input.result.error.message,
    };
  }

  return payload;
}
