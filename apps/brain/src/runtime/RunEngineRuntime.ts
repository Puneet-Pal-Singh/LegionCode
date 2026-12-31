import type { DurableObjectState as LegacyDurableObjectState } from "@cloudflare/workers-types";
import { z } from "zod";
import { DurableObject } from "cloudflare:workers";
import type { Env } from "../types/ai";
import { errorResponse, jsonResponse } from "../http/response";
import {
  ValidationError,
  isDomainError,
  mapDomainErrorToHttp,
} from "../domain/errors";
import { parseRequestBody, validateWithSchema } from "../http/validation";
import {
  type BYOKDiscoveredProviderModelsQuery,
  BYOKDiscoveredProviderModelsQuerySchema,
  BYOKDiscoveredProviderModelsRefreshResponseSchema,
  BYOKDisconnectRequestSchema,
  BYOKPreferencesPatchSchema,
  BYOKValidateRequestSchema,
  ProviderIdSchema,
  type BYOKDisconnectRequest,
  type BYOKPreferencesPatch,
  type BYOKValidateRequest,
  type ProviderId,
} from "@repo/shared-types";
import {
  ProviderRateLimitService,
  readByokEncryptionConfig,
} from "../services/providers";
import { RunIdSchema } from "@repo/platform-protocol";
import { HostedProviderConnectRequestSchema, type HostedProviderConnectRequest } from "../schemas/provider";
import { ProviderConfigService } from "../services/providers/ProviderConfigService";
import { createPostgresProviderConfigService } from "../services/providers/stores/PostgresStoreFactory";
import { AXIS_PROVIDER_ID } from "../services/providers/axis";
import {
  MAX_SCOPE_IDENTIFIER_LENGTH,
  SAFE_SCOPE_IDENTIFIER_REGEX,
  type ProviderRuntimeScopeInput,
} from "../types/provider-scope";
import {
  RunEngineRequestHandler,
  type RunEngineRequestLock,
} from "./RunEngineRequestHandler";
import { InMemoryRunInterruptRegistry } from "./RunInterruptRegistry";
import { InMemoryRunApprovalResolutionRegistry } from "./RunApprovalResolutionRegistry";
import { InMemoryRunContextCompactionRegistry } from "./RunContextCompactionRegistry";
import { InMemoryRunThreadInputRegistry } from "./RunThreadInputRegistry";
import { startupSettlementPath } from "./StartupSettlement";
import { RunExecutionLock } from "./RunExecutionLock";
import { retainNativeAttempt } from "./RetainedNativeAttempt";
import { runEngineJsonResponse, withRunEngineHeaders } from "./RunEngineHttpResponse";
import { ThreadInputCommandService } from "../services/thread-inputs/ThreadInputCommandService";
import { QueueCapacityWakeup } from "../services/thread-inputs/QueueCapacityWakeup";
import { reportBrainError } from "../core/observability/BrainErrorReporter";

const ScopeIdSchema = z
  .string()
  .min(1)
  .max(MAX_SCOPE_IDENTIFIER_LENGTH)
  .regex(SAFE_SCOPE_IDENTIFIER_REGEX);
const RefreshModelsRequestSchema = z.object({
  providerId: ProviderIdSchema,
});
const CredentialLabelMutationRequestSchema = z.object({
  credentialId: z.string().uuid(),
  label: z.string().min(1).max(256),
});

export class RunEngineRuntime extends DurableObject {
  private readonly executionLock = new RunExecutionLock();
  private readonly withExecutionLock: RunEngineRequestLock = Object.assign(
    <T>(runId: string, operation: () => Promise<T>) =>
      this.executionLock.run(runId, operation),
    {
      hasQueuedOrActiveRun: (runId: string) =>
        this.executionLock.hasQueuedOrActiveRun(runId),
    },
  );
  private readonly interruptRegistry = new InMemoryRunInterruptRegistry();
  private readonly approvalResolutionRegistry =
    new InMemoryRunApprovalResolutionRegistry();
  private readonly contextCompactionRegistry =
    new InMemoryRunContextCompactionRegistry();
  private readonly threadInputRegistry = new InMemoryRunThreadInputRegistry();

  private readonly requestHandler: RunEngineRequestHandler;
  private readonly threadInputs: ThreadInputCommandService;
  private readonly ready: Promise<void>;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // One handler owns the existing durable scope codec throughout this DO
    // activation, including interleaved Stop and execute requests.
    this.requestHandler = this.createRequestHandler();
    this.threadInputs = new ThreadInputCommandService(env, new QueueCapacityWakeup(ctx.storage), {
      id: ctx.id.toString(),
      settle: command => this.requestHandler.settleStartup(command),
    });
    this.ready = ctx.blockConcurrencyWhile(() => this.requestHandler.reconcileRuntimeClaims());
  }

  async alarm(): Promise<void> {
    await this.ready;
    const request = new Request("https://run-engine/thread/inputs/retry");
    try {
      await this.threadInputs.retryCapacityBlockedHead(request);
    } catch (error) {
      reportBrainError(this.env as Env, { request, operation: "run.engine.queue-capacity", error });
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const env = this.env as Env;
    await this.ready;
    const requestHandler = this.requestHandler;
    if (url.pathname === "/lifecycle-events" && request.method === "GET") {
      return requestHandler.handleLifecycleEventsRequest(request);
    }

    if (url.pathname === startupSettlementPath && request.method === "POST") {
      return requestHandler.handleStartupSettlement(request);
    }

    // Retry an exact reconciliation if an older PG request committed after
    // the initial wake read. Live owners are fenced out by their registry.
    await requestHandler.reconcileRuntimeClaims();

    if (url.pathname === "/execute" && request.method === "POST") {
      return retainNativeAttempt({
        owner: this.ctx,
        execute: observer => requestHandler.handleExecuteRequest(request, observer),
        accepted: ({ admission }) => withRunEngineHeaders(request, env,
          runEngineJsonResponse(request, env, { accepted: true, runId: admission.runId,
            sessionId: admission.sessionId, workspaceId: admission.workspaceId,
            threadId: admission.threadId, turnId: admission.turnId, runAttemptId: admission.runAttemptId }, 202), {
              "X-Run-Id": admission.runId, "X-Thread-Id": admission.threadId,
              "X-Turn-Id": admission.turnId, "X-Run-Attempt-Id": admission.runAttemptId,
          }),
        settled: (attempt, disposition) => this.threadInputs.onNativeAttemptSettled(request, attempt, disposition),
        reportError: error => reportBrainError(env, { request, operation: "run.engine.retained-attempt", error }),
      });
    }

    if (url.pathname === "/turn/start" && request.method === "POST") {
      return requestHandler.handleTurnStartRequest(request);
    }

    if (url.pathname === "/thread/inputs/steer" && request.method === "POST") {
      return requestHandler.handleThreadInputSteerRequest(request);
    }

    if (url.pathname === "/scope" && request.method === "GET") {
      return requestHandler.handleWorkspaceScopeRequest(request);
    }

    if (url.pathname === "/turn/scope" && request.method === "GET") {
      return requestHandler.handleTurnScopeRequest(request);
    }

    if (url.pathname === "/summary" && request.method === "GET") {
      return requestHandler.handleSummaryRequest(request);
    }

    if (url.pathname === "/events" && request.method === "GET") {
      return requestHandler.handleEventsRequest(request);
    }

    if (url.pathname === "/turn-diff" && request.method === "GET") {
      return requestHandler.handleTurnDiffRequest(request);
    }

    if (url.pathname === "/activity" && request.method === "GET") {
      return requestHandler.handleActivityRequest(request);
    }

    if (url.pathname === "/interrupt" && request.method === "POST") {
      return requestHandler.handleInterruptRequest(request);
    }

    if (url.pathname === "/interrupt-subagent" && request.method === "POST") {
      return requestHandler.handleSubagentRequest(request, "interrupt-subagent");
    }
    if (url.pathname === "/message-subagent" && request.method === "POST") {
      return requestHandler.handleSubagentRequest(request, "message-subagent");
    }
    if (url.pathname === "/permissions" && request.method === "POST") {
      return requestHandler.handleTurnPermissionsRequest(request);
    }

    if (url.pathname === "/compact" && request.method === "POST") {
      return requestHandler.handleContextCompactionRequest(request);
    }

    if (url.pathname === "/approval" && request.method === "POST") {
      return requestHandler.handleApprovalRequest(request);
    }

    if (url.pathname === "/worker-approval" && request.method === "POST") {
      return requestHandler.handleWorkerApprovalRead(request);
    }

    if (url.pathname === "/lifecycle-approval" && request.method === "POST") {
      return requestHandler.handleLifecycleApprovalRequest(request);
    }

    if (url.pathname === "/lifecycle-user-input" && request.method === "POST") {
      return requestHandler.handleUserInputResponse(request);
    }

    if (url.pathname === "/debug/runtime" && request.method === "GET") {
      return requestHandler.handleRuntimeDebugRequest(request);
    }

    if (url.pathname.startsWith("/providers/")) {
      return this.handleProviderRequest(request, url);
    }

    return errorResponse(request, env, "Not Found", 404);
  }

  private async handleProviderRequest(
    request: Request,
    url: URL,
  ): Promise<Response> {
    const correlationId = Math.random().toString(36).substring(7);
    const env = this.env as Env;

    try {
      const scope = this.resolveProviderScope(request, correlationId);
      const configService = this.createProviderConfigService(
        scope,
        correlationId,
      );
      const rateLimitService = this.createProviderRateLimitService(scope);

      if (url.pathname === "/providers/connect") {
        if (request.method !== "POST") {
          return errorResponse(request, env, "Method Not Allowed", 405);
        }
        await rateLimitService.enforce("connect");
        const body = await parseRequestBody(request, correlationId);
        const validatedRequest = validateWithSchema<HostedProviderConnectRequest>(
          body,
          HostedProviderConnectRequestSchema,
          correlationId,
        );
        const response = await configService.connect(validatedRequest);
        return jsonResponse(request, env, response);
      }

      if (url.pathname === "/providers/disconnect") {
        if (request.method !== "POST") {
          return errorResponse(request, env, "Method Not Allowed", 405);
        }
        const body = await parseRequestBody(request, correlationId);
        const validatedRequest = validateWithSchema<BYOKDisconnectRequest>(
          body,
          BYOKDisconnectRequestSchema,
          correlationId,
        );
        const response = await configService.disconnect(validatedRequest);
        return jsonResponse(request, env, response);
      }

      if (url.pathname === "/providers/status") {
        if (request.method !== "GET") {
          return errorResponse(request, env, "Method Not Allowed", 405);
        }
        const providers = await configService.getStatus();
        return jsonResponse(request, env, { providers });
      }

      if (url.pathname === "/providers/models") {
        if (request.method !== "GET") {
          return errorResponse(request, env, "Method Not Allowed", 405);
        }
        const providerIdParam = url.searchParams.get("providerId");
        if (!providerIdParam) {
          throw new ValidationError(
            "Missing required query parameter: providerId",
            "MISSING_PROVIDER_ID",
            correlationId,
          );
        }

        const providerId = validateWithSchema<ProviderId>(
          providerIdParam,
          ProviderIdSchema,
          correlationId,
        );
        const discoveryQuery =
          validateWithSchema<BYOKDiscoveredProviderModelsQuery>(
            {
              view: url.searchParams.get("view") ?? undefined,
              surface: url.searchParams.get("surface") ?? undefined,
              limit: url.searchParams.get("limit") ?? undefined,
              cursor: url.searchParams.get("cursor") ?? undefined,
            },
            BYOKDiscoveredProviderModelsQuerySchema,
            correlationId,
          );
        const discovered = await configService.getDiscoveredModels(
          providerId,
          discoveryQuery,
        );
        return jsonResponse(request, env, discovered);
      }

      if (url.pathname === "/providers/models/refresh") {
        if (request.method !== "POST") {
          return errorResponse(request, env, "Method Not Allowed", 405);
        }
        const body = await parseRequestBody(request, correlationId);
        const refreshRequest = validateWithSchema<{ providerId: ProviderId }>(
          body,
          RefreshModelsRequestSchema,
          correlationId,
        );
        const response = await configService.refreshDiscoveredModels(
          refreshRequest.providerId,
        );
        const validatedResponse = validateWithSchema(
          response,
          BYOKDiscoveredProviderModelsRefreshResponseSchema,
          correlationId,
        );
        return jsonResponse(request, env, validatedResponse);
      }

      if (url.pathname === "/providers/catalog") {
        if (request.method !== "GET") {
          return errorResponse(request, env, "Method Not Allowed", 405);
        }
        const response = await configService.getCatalog();
        return jsonResponse(request, env, response);
      }

      if (url.pathname === "/providers/connections") {
        if (request.method !== "GET") {
          return errorResponse(request, env, "Method Not Allowed", 405);
        }
        const response = await configService.getConnections();
        return jsonResponse(request, env, response);
      }

      if (url.pathname === `/providers/${AXIS_PROVIDER_ID}/quota`) {
        if (request.method !== "GET") {
          return errorResponse(request, env, "Method Not Allowed", 405);
        }
        const response = await configService.getAxisQuotaStatus();
        return jsonResponse(request, env, response);
      }

      if (url.pathname === "/providers/validate") {
        if (request.method !== "POST") {
          return errorResponse(request, env, "Method Not Allowed", 405);
        }
        await rateLimitService.enforce("validate");
        const body = await parseRequestBody(request, correlationId);
        const validatedRequest = validateWithSchema<BYOKValidateRequest>(
          body,
          BYOKValidateRequestSchema,
          correlationId,
        );
        const response = await configService.validate(validatedRequest);
        return jsonResponse(request, env, response);
      }

      if (url.pathname === "/providers/preferences") {
        if (request.method === "GET") {
          const response = await configService.getPreferences();
          return jsonResponse(request, env, response);
        }

        if (request.method !== "PATCH") {
          return errorResponse(request, env, "Method Not Allowed", 405);
        }
        const body = await parseRequestBody(request, correlationId);
        const patch = validateWithSchema<BYOKPreferencesPatch>(
          body,
          BYOKPreferencesPatchSchema,
          correlationId,
        );
        const response = await configService.updatePreferences(patch);
        return jsonResponse(request, env, response);
      }

      if (url.pathname === "/providers/preferences/credential-labels") {
        if (request.method !== "POST") {
          return errorResponse(request, env, "Method Not Allowed", 405);
        }
        const body = await parseRequestBody(request, correlationId);
        const input = validateWithSchema<{
          credentialId: string;
          label: string;
        }>(body, CredentialLabelMutationRequestSchema, correlationId);
        const response = await configService.setCredentialLabel(
          input.credentialId,
          input.label,
        );
        return jsonResponse(request, env, response);
      }

      if (
        url.pathname.startsWith("/providers/preferences/credential-labels/")
      ) {
        if (request.method !== "DELETE") {
          return errorResponse(request, env, "Method Not Allowed", 405);
        }
        const credentialId = this.parseCredentialLabelPath(url, correlationId);
        const response =
          await configService.deleteCredentialLabel(credentialId);
        return jsonResponse(request, env, response);
      }

      return errorResponse(request, env, "Not Found", 404);
    } catch (error: unknown) {
      if (isDomainError(error)) {
        const { status, code, message, metadata } = mapDomainErrorToHttp(error);
        return errorResponse(request, env, message, status, code, metadata);
      }

      reportBrainError(env, {
        request,
        operation: "runtime.provider.route",
        error,
        context: { correlationId },
      });
      return errorResponse(
        request,
        env,
        "Internal server error",
        500,
        "RUNTIME_PROVIDER_ROUTE_FAILED",
      );
    }
  }

  private resolveProviderScope(
    request: Request,
    correlationId: string,
  ): ProviderRuntimeScopeInput {
    const rawRunId = request.headers.get("X-Run-Id");
    const runId =
      rawRunId === null
        ? undefined
        : this.parseRequiredRunId(rawRunId, correlationId);
    return {
      ...(runId === undefined ? {} : { runId }),
      userId: this.parseRequiredScopeHeader(
        request.headers.get("X-User-Id"),
        "X-User-Id",
        correlationId,
      ),
      workspaceId: this.parseRequiredScopeHeader(
        request.headers.get("X-Workspace-Id"),
        "X-Workspace-Id",
        correlationId,
      ),
    };
  }

  private createProviderConfigService(
    scope: ProviderRuntimeScopeInput,
    _correlationId: string,
  ): ProviderConfigService {
    const env = this.env as Env;
    return createPostgresProviderConfigService(
      env,
      scope.userId,
      scope.workspaceId,
      scope.runId,
    );
  }

  private createProviderRateLimitService(
    scope: ProviderRuntimeScopeInput,
  ): ProviderRateLimitService {
    return ProviderRateLimitService.fromEnv(
      this.ctx as unknown as LegacyDurableObjectState,
      scope,
      this.env as Env,
    );
  }

  private resolveProviderEncryptionConfig(correlationId: string) {
    const env = this.env as Env;
    const config = readByokEncryptionConfig(env);
    if (!config) {
      throw new ValidationError(
        "Missing dedicated BYOK credential encryption key (BYOK_CREDENTIAL_ENCRYPTION_KEY)",
        "MISSING_BYOK_ENCRYPTION_KEY",
        correlationId,
      );
    }
    return config;
  }

  private parseRequiredRunId(
    value: string | null,
    correlationId: string,
  ): string {
    if (!value || value.trim().length === 0) {
      throw new ValidationError(
        "Missing required X-Run-Id header",
        "MISSING_RUN_ID",
        correlationId,
      );
    }
    return validateWithSchema<string>(value.trim(), RunIdSchema, correlationId);
  }

  private parseRequiredScopeHeader(
    value: string | null,
    fieldName: string,
    correlationId: string,
  ): string {
    if (!value || value.trim().length === 0) {
      throw new ValidationError(
        `Missing required ${fieldName} header`,
        "MISSING_SCOPE_IDENTIFIER",
        correlationId,
      );
    }

    try {
      return validateWithSchema<string>(
        value.trim(),
        ScopeIdSchema,
        correlationId,
      );
    } catch {
      throw new ValidationError(
        `Invalid ${fieldName} header`,
        "INVALID_SCOPE_IDENTIFIER",
        correlationId,
      );
    }
  }

  private parseCredentialLabelPath(url: URL, correlationId: string): string {
    const match = url.pathname.match(
      /^\/providers\/preferences\/credential-labels\/([^/]+)$/,
    );
    if (!match?.[1]) {
      throw new ValidationError(
        "Invalid credential label path",
        "INVALID_CREDENTIAL_PATH",
        correlationId,
      );
    }

    return validateWithSchema<string>(
      decodeURIComponent(match[1]),
      z.string().uuid(),
      correlationId,
    );
  }

  private createRequestHandler(): RunEngineRequestHandler {
    return new RunEngineRequestHandler(
      this.ctx,
      this.env as Env,
      this.withExecutionLock,
      undefined,
      {
        interruptRegistry: this.interruptRegistry,
        approvalResolutionRegistry: this.approvalResolutionRegistry,
        contextCompactionRegistry: this.contextCompactionRegistry,
        threadInputRegistry: this.threadInputRegistry,
      },
    );
  }
}
