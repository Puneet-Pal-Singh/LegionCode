// apps/brain/src/index.ts
import { handleDesktopApp } from "./controllers/DesktopApp";
import { ChatController } from "./controllers/ChatController";
import { AuthController } from "./controllers/AuthController";
import { DesktopBrowserController } from "./controllers/DesktopBrowserController";
import { DesktopGitHubPublicationController } from "./controllers/DesktopGitHubPublicationController";
import { RunController } from "./controllers/RunController";
import { RuntimeController } from "./controllers/RuntimeController";
import { RuntimeEventController } from "./controllers/RuntimeEventController";
import { ChatMediaController } from "./controllers/ChatMediaController";
import { HookDefinitionController } from "./controllers/HookDefinitionController";
import { AppServerController } from "./controllers/AppServerController";
import { handleOptions, getCorsHeaders } from "./lib/cors";
import { Env } from "./types/ai";
import { RunEngineRuntime } from "./runtime/RunEngineRuntime";
import { RunAdmissionLimiter } from "./runtime/RunAdmissionLimiter";
import { DesktopGitHubPublicationCustody } from "./services/github/DesktopGitHubPublicationCustody";
import { getBrainRuntimeHeaders } from "./core/observability/runtime";
import { cleanDeletedAccounts } from "./services/edit-artifacts/AccountArtifactCleanup";
import { EditArtifactRetentionService } from "./services/edit-artifacts/EditArtifactRetentionService";
import {
  getOrCreateCorrelationId,
  reportBrainError,
  withCorrelationId,
  withObservabilityHeaders,
} from "./core/observability/BrainErrorReporter";

export { HarnessTeamRuntime } from "./runtime/HarnessTeamRuntime";
export { DesktopGitHubPublicationCustody, RunEngineRuntime, RunAdmissionLimiter };

/**
 * Route configuration type with HTTP method support
 */
interface RouteConfig {
  pattern: RegExp;
  method: string;
  handler: (
    request: Request,
    env: Env,
    context?: ExecutionContext,
  ) => Promise<Response>;
}

/**
 * Router class - Single Responsibility: Route matching only
 * Follows Open/Closed: New routes can be added without modifying existing code
 * Now includes HTTP method matching for RESTful API design
 */
class Router {
  private routes: RouteConfig[] = [];

  add(
    pattern: RegExp,
    handler: RouteConfig["handler"],
    method: string = "GET",
  ): void {
    this.routes.push({ pattern, method: method.toUpperCase(), handler });
  }

  async match(
    request: Request,
    env: Env,
    context?: ExecutionContext,
  ): Promise<Response | null> {
    const url = new URL(request.url);
    const requestMethod = request.method.toUpperCase();

    for (const route of this.routes) {
      if (route.pattern.test(url.pathname) && route.method === requestMethod) {
        return await route.handler(request, env, context);
      }
    }

    return null;
  }
}

/**
 * Create and configure router with all application routes
 * Separates route configuration from request handling logic
 */
function createRouter(): Router {
  const router = new Router();

  // Chat routes
  router.add(/^\/app-server\/request$/, AppServerController.request, "POST");
  router.add(
    /^\/api\/chat(?:\/.*)?$/,
    ChatController.handleLegacyRoute,
    "POST",
  );
  router.add(/^\/api\/chat\/media\/[^/]+$/, ChatMediaController.get, "GET");
  router.add(
    /^\/api\/debug\/runtime$/,
    RuntimeController.getRuntimeDebug,
    "GET",
  );
  router.add(
    /^\/internal\/runtime\/events$/,
    (request, env) =>
      RuntimeEventController.acceptInternalRuntimeEvent(request, env),
    "POST",
  );

  // Account and browser handoff routes remain reachable without a cloud grant.
  router.add(/^\/auth\/(github|google)\/(login|link)$/, AuthController.handleLogin);
  router.add(/^\/auth\/github\/(?:reauthorize|restore)$/, AuthController.startRepositoryAccess, "POST");
  router.add(/^\/auth\/(github|google)\/callback$/, AuthController.handleCallback);
  router.add(/^\/auth\/confirm-link$/, AuthController.confirmLink, "POST");
  router.add(/^\/auth\/delete-account$/, AuthController.deleteAccount, "POST");
  router.add(/^\/auth\/remove$/, AuthController.remove, "POST");
  router.add(/^\/auth\/session$/, AuthController.handleGetSession);
  router.add(/^\/auth\/logout$/, AuthController.handleLogout, "POST");
  router.add(/^\/auth\/desktop\/start$/, DesktopBrowserController.start);
  router.add(/^\/auth\/desktop\/confirm$/, DesktopBrowserController.confirm);
  router.add(/^\/auth\/desktop\/cancel$/, DesktopBrowserController.cancel, "POST");
  router.add(/^\/auth\/desktop\/approve$/, DesktopBrowserController.approve, "POST");
  router.add(/^\/auth\/desktop\/redeem$/, DesktopBrowserController.redeem, "POST");
  router.add(
    /^\/desktop\/local-publication\/installation-token$/,
    DesktopGitHubPublicationController.request,
    "POST",
  );

  router.add(
    /^\/api\/workspaces\/[^/]+\/hooks$/,
    HookDefinitionController.list,
    "GET",
  );
  router.add(
    /^\/api\/workspaces\/[^/]+\/hooks\/[^/]+$/,
    HookDefinitionController.upsert,
    "PUT",
  );
  router.add(
    /^\/api\/workspaces\/[^/]+\/hooks\/[^/]+$/,
    HookDefinitionController.delete,
    "DELETE",
  );
  router.add(/^\/api\/run\/summary$/, RunController.getSummary, "GET");
  router.add(/^\/api\/run\/events$/, RunController.getEvents, "GET");
  router.add(/^\/api\/run\/activity$/, RunController.getActivity, "GET");
  router.add(/^\/api\/run\/approval$/, RunController.approve, "POST");
  return router;
}

/**
 * Main request handler
 * Delegates to controllers - follows Dependency Inversion Principle
 */
export default {
  async fetch(
    request: Request,
    env: Env,
    context: ExecutionContext,
  ): Promise<Response> {
    const correlationId = getOrCreateCorrelationId(request);
    const correlatedRequest = withCorrelationId(request, correlationId);
    if (new URL(request.url).origin === env.DESKTOP_APP_ORIGIN) {
      return withObservabilityHeaders(await handleDesktopApp(request, env), correlationId);
    }
    const optionsResponse = handleOptions(correlatedRequest, env);
    if (optionsResponse) return optionsResponse;

    const router = createRouter();

    try {
      const response = await router.match(correlatedRequest, env, context);

      if (response) {
        return withObservabilityHeaders(response, correlationId);
      }

      return withObservabilityHeaders(
        new Response(
          JSON.stringify({
            error: "Not Found",
            path: new URL(request.url).pathname,
          }),
          {
            status: 404,
            headers: {
              ...getCorsHeaders(correlatedRequest, env),
              ...getBrainRuntimeHeaders(env),
              "Content-Type": "application/json",
            },
          },
        ),
        correlationId,
      );
    } catch (error: unknown) {
      reportBrainError(env, {
        request: correlatedRequest,
        operation: "http.router.dispatch",
        error,
      });

      return withObservabilityHeaders(
        new Response(
          JSON.stringify({
            error: "Internal Server Error",
            code: "HTTP_REQUEST_FAILED",
            correlationId,
          }),
          {
            status: 500,
            headers: {
              ...getCorsHeaders(correlatedRequest, env),
              ...getBrainRuntimeHeaders(env),
              "Content-Type": "application/json",
            },
          },
        ),
        correlationId,
      );
    }
  },

  async scheduled(
    _event: ScheduledEvent,
    env: Env,
    _ctx: ExecutionContext,
  ): Promise<void> {
    _ctx.waitUntil(cleanDeletedAccounts(env));
    const result = await new EditArtifactRetentionService(
      env,
    ).expireArtifacts();
    console.log(
      `[edit-artifacts/retention] expired=${result.expiredCount} repaired_pending=${result.repairedPendingCount}`,
    );
  },
};
