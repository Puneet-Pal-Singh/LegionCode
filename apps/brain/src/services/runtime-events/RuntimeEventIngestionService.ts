import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  InternalRuntimeEventRequestSchema,
  type InternalRuntimeEventRequest,
} from "@repo/shared-types";
import type {
  RuntimeEventInboxAcceptResult,
  RuntimeEventInboxRepository,
} from "@repo/persistence";
import { ParseError, ValidationError } from "../../domain/errors";
import type { RuntimeEventSignatureVerifier } from "./RuntimeEventSignatureVerifier";
import {
  RuntimeEventProcessor,
  type RuntimeEventProcessorPort,
} from "./RuntimeEventProcessor";
import type { Env } from "../../types/ai";
import { formatDiagnosticLogLine } from "../../lib/diagnostic-log";

export interface RuntimeEventIngestionInput {
  rawBody: string;
  headers: Headers;
}

export class RuntimeEventIngestionService {
  private processor: RuntimeEventProcessorPort;

  constructor(
    private readonly repository: RuntimeEventInboxRepository,
    private readonly verifier: RuntimeEventSignatureVerifier,
    env: Env,
    processor?: RuntimeEventProcessorPort,
  ) {
    this.processor = processor ?? new RuntimeEventProcessor(env);
  }

  async lookupPlan(input: RuntimeEventIngestionInput): Promise<RuntimeEventInboxAcceptResult> {
    await this.verifier.verify(input);
    const { lookup } = z.object({ lookup: InternalRuntimeEventRequestSchema }).strict().parse(parseJson(input.rawBody));
    if (lookup.eventType !== "runtime.plan.prepared") throw new ValidationError("Invalid receipt lookup");
    const entry = await this.repository.find(lookup.source, lookup.idempotencyKey);
    if (!entry) throw new ValidationError("Plan receipt unavailable");
    return confirmedPlan(lookup, { entry, inserted: false });
  }

  async accept(
    input: RuntimeEventIngestionInput,
  ): Promise<RuntimeEventInboxAcceptResult> {
    await this.verifier.verify({
      rawBody: input.rawBody,
      headers: input.headers,
    });

    const event = parseRuntimeEvent(input.rawBody);
    const result = await this.repository.accept(event);

    // A duplicate cannot repair or process another event under a reused key.
    if (event.eventType === "runtime.plan.prepared" && !result.inserted)
      return confirmedPlan(event, result);

    if (result.inserted || result.entry.status !== "processed") {
      try {
        await this.processor.process(event);
        const processedEntry = await this.repository.markProcessed(
          result.entry.id,
          new Date().toISOString(),
        );
        const processed = { ...result, entry: processedEntry };
        return event.eventType === "runtime.plan.prepared" ? confirmedPlan(event, processed) : processed;
      } catch (error) {
        console.error(
          formatDiagnosticLogLine("runtime-event/ingestion", "failed", {
            eventType: event.eventType,
            idempotencyKey: event.idempotencyKey,
            runId: readPayloadString(event.payload, "runId") ?? "missing",
            sessionId:
              readPayloadString(event.payload, "sessionId") ?? "missing",
            inboxEntryId: result.entry.id,
            error,
          }),
        );
        await this.repository.markFailed(
          result.entry.id,
          error instanceof Error ? error.message : String(error),
        );
        throw new Error(
          `Failed to process runtime event: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }

    return result;
  }
}

function confirmedPlan(event: InternalRuntimeEventRequest, result: RuntimeEventInboxAcceptResult) {
  const { source, eventType, idempotencyKey, payloadSchemaVersion, payload, status, processedAt, errorMessage } = result.entry;
  if (status !== "processed" || !processedAt || errorMessage !== undefined ||
      !isDeepStrictEqual(event, { source, eventType, idempotencyKey, payloadSchemaVersion, payload }))
    throw new ValidationError("Plan receipt mismatch");
  return result;
}

function parseRuntimeEvent(rawBody: string): InternalRuntimeEventRequest {
  const parsed = parseJson(rawBody);
  const result = InternalRuntimeEventRequestSchema.safeParse(parsed);

  if (!result.success) {
    const details = result.error.errors
      .map((error) => `${error.path.join(".") || "body"}: ${error.message}`)
      .join("; ");
    throw new ValidationError(
      `Invalid runtime event body: ${details}`,
      "INVALID_RUNTIME_EVENT_BODY",
    );
  }

  return result.data;
}

function parseJson(rawBody: string): unknown {
  try {
    return JSON.parse(rawBody) as unknown;
  } catch {
    throw new ParseError(
      "Malformed runtime event JSON body",
      "MALFORMED_RUNTIME_EVENT_BODY",
    );
  }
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
