import { RunIdSchema } from "@repo/platform-protocol";
import { z } from "zod";
import { RuntimeEventSignatureVerifier } from "../services/runtime-events/RuntimeEventSignatureVerifier";
import type { RuntimeEventInboxAcceptResult } from "@repo/persistence";
import { isDomainError, mapDomainErrorToHttp } from "../domain/errors";
import { errorResponse, jsonResponse } from "../http/response";
import { withPostgresRuntimeEventIngestionService } from "../services/runtime-events/PostgresRuntimeEventIngestionFactory";
import type { RuntimeEventIngestionService } from "../services/runtime-events/RuntimeEventIngestionService";
import type { Env } from "../types/ai";
import { reportBrainError } from "../core/observability/BrainErrorReporter";

export interface RuntimeEventControllerDependencies {
  withService<T>(
    env: Env,
    callback: (service: RuntimeEventIngestionService) => Promise<T>,
  ): Promise<T>;
}

const DEFAULT_DEPENDENCIES: RuntimeEventControllerDependencies = {
  withService: withPostgresRuntimeEventIngestionService,
};

export class RuntimeEventController {
  static async acceptInternalRuntimeEvent(
    request: Request,
    env: Env,
    dependencies: RuntimeEventControllerDependencies = DEFAULT_DEPENDENCIES,
  ): Promise<Response> {
    try {
      const rawBody = await request.text();
      if (request.headers.get("X-Plan-Confirmation") === "1") {
        const secret = env.INTERNAL_RUNTIME_EVENT_SECRET?.trim();
        if (!secret) return new Response(null, { status: 403 });
        await new RuntimeEventSignatureVerifier(secret).verify({ rawBody, headers: request.headers });
        const { runId, requestId } = z.object({
          runId: RunIdSchema, requestId: z.string().regex(/^[a-f0-9]{64}$/),
        }).strict().parse(JSON.parse(rawBody));
        const engine = env.RUN_ENGINE_RUNTIME.get(env.RUN_ENGINE_RUNTIME.idFromName(runId));
        return await engine.fetch("https://run-engine/plan/confirm", {
          method: "POST", headers: { "X-Plan-Confirmation": requestId },
        }) as unknown as Response;
      }
      const input = { rawBody, headers: request.headers };
      const result = await dependencies.withService(env, service =>
        request.headers.get("X-Plan-Receipt") === "lookup" ? service.lookupPlan(input) : service.accept(input));

      return jsonResponse(request, env, toResponseBody(result), {
        status: result.inserted ? 202 : 200,
      });
    } catch (error) {
      return toRuntimeEventErrorResponse(request, env, error);
    }
  }
}

function toResponseBody(result: RuntimeEventInboxAcceptResult): {
  accepted: true;
  inserted: boolean;
  eventId: string;
  status: string;
} {
  const { source, eventType, idempotencyKey, payloadSchemaVersion, payload } = result.entry;
  return {
    accepted: true,
    inserted: result.inserted,
    eventId: result.entry.id,
    status: result.entry.status,
    ...(result.entry.eventType === "runtime.plan.prepared"
      ? { receipt: { source, eventType, idempotencyKey, payloadSchemaVersion, payload } } : {}),
  };
}

function toRuntimeEventErrorResponse(
  request: Request,
  env: Env,
  error: unknown,
): Response {
  if (isDomainError(error)) {
    const mapped = mapDomainErrorToHttp(error);
    return errorResponse(
      request,
      env,
      mapped.message,
      mapped.status,
      mapped.code,
      mapped.metadata,
    );
  }

  reportBrainError(env, {
    request,
    operation: "runtime.event.ingestion",
    error,
  });
  return errorResponse(
    request,
    env,
    "Runtime event ingestion failed",
    500,
    "RUNTIME_EVENT_INGESTION_FAILED",
  );
}
