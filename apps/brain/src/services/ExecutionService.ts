import type { PullRequestPort } from "@legioncode/execution-engine/runtime/tools/PullRequestTools";
import { Env } from "../types/ai";
import { decryptToken, GitHubAPIClient, PullRequestStateError, runPullRequestAction } from "@legioncode/github-bridge";
import {
  sanitizeLogPayload,
  sanitizeUnknownError,
} from "../core/security/LogSanitizer";
import { formatDiagnosticLogLine } from "../lib/diagnostic-log";
import {
  describeGitHubScopeBoundaryError,
  parseGitHubScopeList,
  resolveGitHubScopeBoundary,
} from "./github/GitHubScopeMatrix";
import { toCanonicalGitExecutionAction } from "../lib/gitExecutionActions";
import type {
  CreatePullRequestFromRunPayload,
  GitStatusResponse,
} from "@repo/shared-types";
import type { ProtocolError } from "@repo/platform-protocol";
import {
  GIT_MUTATION_TIMEOUT_MS,
  GIT_STATUS_TIMEOUT_MS,
} from "./gitExecutionTimeouts";
import { getUserSessionByUserId, withIssueAccess } from "./AuthService";
import {
  parseSecureExecutionOutcome,
  SecureExecutionContractViolationError,
  type SecureExecutionError,
  type SecureExecutionMetrics,
  type SecureExecutionOutcome,
  type SecureExecutionStatus,
} from "./secure-execution/SecureExecutionContract";
import { SecureRuntimeFailureMapper } from "./secure-execution/SecureRuntimeFailureMapper";
import {
  NativeExecutionLifetime,
  observeExecutionWithTimeout,
  type NativeExecutionOperation,
} from "./secure-execution/NativeExecutionLifetime";
import type { SecureExecutionWorkspaceScope } from "../runtime/RuntimeWorkspaceScope";
import {
  SecureExecutionSessionClient,
  SecureExecutionSessionRecoveryError,
  type SecureExecutionSessionPort,
  type SecureExecutionSessionHandle,
} from "./secure-execution/SecureExecutionSessionClient";

const DEFAULT_EXECUTION_TIMEOUT_MS = 120_000;

type SecureExecutionTaskResponse = SecureExecutionOutcome;

interface SecureExecutionTaskResult {
  outcome: SecureExecutionTaskResponse;
  httpStatus: number;
}

interface LegacyExecutionResult {
  success: boolean;
  status?: SecureExecutionStatus;
  output?: string;
  error?: string | SecureExecutionError;
  metrics?: SecureExecutionMetrics;
  title?: string;
  metadata?: Record<string, unknown>;
  diagnostics?: Array<{ severity: "error"; message: string }>;
  truncated?: boolean;
}

interface ExecutionOptions {
  issueReadBinding?: string;
  assertCanDispatch?: (accessExpiresAtMs?: number) => void;
  onOutput?: (chunk: { message: string; source?: "stdout" | "stderr"; timestamp?: number }) => Promise<void> | void;
  scope?: SecureExecutionWorkspaceScope;
  signal?: AbortSignal;
}

const secureRuntimeFailureMapper = new SecureRuntimeFailureMapper();

interface GitHubAuthState {
  token: string;
  persistedScopes: string[] | null;
}

/**
 * ExecutionService - Handles plugin execution with secure token pass-through
 *
 * Following GEMINI.md:
 * - Brain (Control Plane) handles auth and orchestration
 * - Muscle (Data Plane) handles execution
 * - Tokens are passed securely from Brain to Muscle
 */
export class ExecutionService {
  private readonly issueOwner?: string;
  private readonly workspaceScope: SecureExecutionWorkspaceScope;
  private readonly executionSession: SecureExecutionSessionPort;
  private readonly nativeExecutionLifetime = new NativeExecutionLifetime();

  constructor(
    private env: Env,
    private sessionId: string,
    private runId: string,
    private userId?: string,
    workspaceScope?: SecureExecutionWorkspaceScope,
    executionSession?: SecureExecutionSessionPort,
  ) {
    if (!workspaceScope) {
      throw new Error("workspaceScope is required for secure execution");
    }
    this.issueOwner = userId;
    this.workspaceScope = Object.freeze({ ...workspaceScope });
    this.executionSession =
      executionSession ??
      new SecureExecutionSessionClient(env, sessionId, runId, workspaceScope);
  }

  execute(
    plugin: string, action: string, payload: Record<string, unknown>, options?: ExecutionOptions,
  ): Promise<LegacyExecutionResult> {
    // Retain the original public operation before auth, session acquisition or
    // any dispatch can await. Observer completion never retires this evidence.
    const operation = this.nativeExecutionLifetime.registerOperation();
    if (!operation) return Promise.reject(new Error("Native execution dispatch is closed"));
    const capturedOptions = options ? {
      ...options, scope: options.scope ? Object.freeze({ ...options.scope }) : undefined,
    } : undefined;
    return this.nativeExecutionLifetime.retainOriginal(operation, () =>
      this.executeOwned(plugin, action, payload, capturedOptions, operation));
  }

  /** Resolve stored clone authority without entering ordinary session acquisition. */
  private async checkoutToken() {
    const payload = await this.prepareExecutionPayload("git", "git_clone", {});
    return typeof payload.token === "string" ? payload.token : undefined;
  }

  async acquireSavedPlan(input: Parameters<SecureExecutionSessionClient["acquireSavedPlan"]>[0]) {
    const token = await this.checkoutToken();
    if (!token || !(this.executionSession instanceof SecureExecutionSessionClient))
      throw new Error("Saved Plan Git authorization unavailable");
    return this.executionSession.acquireSavedPlan(input, token);
  }

  async bootstrapNativeCheckout(): Promise<void> {
    if (!this.executionSession.bootstrapNativeCheckout) throw new Error("NATIVE_BOOTSTRAP_OWNER_REQUIRED");
    await this.executionSession.bootstrapNativeCheckout(await this.checkoutToken());
  }

  async awaitQuiescence(input: { readonly turnId: string; readonly timeoutMs: number }): Promise<boolean> {
    if (input.turnId !== this.workspaceScope.turnId) return false;
    return await this.nativeExecutionLifetime.awaitQuiescence(input.timeoutMs);
  }

  private async executeOwned(
    plugin: string, action: string, payload: Record<string, unknown>,
    options: ExecutionOptions | undefined, operation: NativeExecutionOperation,
  ): Promise<LegacyExecutionResult> {
    const scope = options?.scope ?? this.workspaceScope;
    if (!scope) {
      throw new SecureExecutionContractViolationError(
        "workspaceScope is required for secure execution",
        400,
      );
    }
    if (scope.runId !== this.runId) {
      throw new Error("Execution workspace scope does not belong to this run.");
    }
    if (!sameWorkspaceScope(scope, this.workspaceScope)) {
      throw new Error(
        "Execution workspace scope must match the server-owned run scope.",
      );
    }
    const executionAction = normalizeExecutionAction(plugin, action);
    const issueRead = plugin === "github" && executionAction === "issue_get";
    console.log(
      formatDiagnosticLogLine("execution/tool", "requested", {
        runId: this.runId,
        sessionId: this.sessionId,
        plugin,
        action: executionAction,
        payloadKeys: Object.keys(sanitizeLogPayload(payload)).sort().join(","),
      }),
    );

    try {
      // Issue reads resolve their bound credential only after session acquisition.
      if (issueRead) {
        if (!options?.issueReadBinding || !options.assertCanDispatch)
          throw new Error("GitHub issue approval required.");
      } else {
        payload = await this.prepareExecutionPayload(plugin, executionAction, payload);
      }

      if (plugin === "git" && executionAction === "git_create_pull_request") {
        this.nativeExecutionLifetime.assertDispatchAllowed(operation);
        const result = await this.executeGitCreatePullRequest(payload, scope);
        operation.receivedResult = true;
        return result;
      }

      const secureExecution = await this.executeSecureTask(
        plugin,
        executionAction,
        payload,
        options,
        scope,
        operation,
      );
      // A response may have been held across revocation. Never forward
      // upstream issue errors, diagnostics or metadata to the generic mapper.
      if (issueRead) {
        options?.signal?.throwIfAborted();
        if (!options?.assertCanDispatch || secureExecution.outcome.status !== "success" || secureExecution.outcome.error)
          throw new Error("GitHub issue response unavailable.");
        options.assertCanDispatch();
        return { success: true, status: "success", output: secureExecution.outcome.output ?? "" };
      }
      logExecutionFailure(
        this.runId,
        this.sessionId,
        plugin,
        executionAction,
        secureExecution.outcome,
      );
      return toLegacyExecutionResult(
        secureExecution,
        createSecureExecutionFailureContext(
          plugin,
          executionAction,
          this.runId,
          scope,
        ),
      );
    } catch (error) {
      if (issueRead) {
        if (options?.signal?.aborted) throw new DOMException("Issue read cancelled.", "AbortError");
        throw new Error("GitHub issue response unavailable.");
      }
      if (error instanceof SecureExecutionContractViolationError) {
        console.error(
          formatDiagnosticLogLine("execution/tool", "contract-violation", {
            runId: this.runId,
            sessionId: this.sessionId,
            plugin,
            action: executionAction,
            httpStatus: error.httpStatus,
            errorMessage: error.message,
          }),
        );
        return toContractViolationExecutionResult(
          error,
          createSecureExecutionFailureContext(
            plugin,
            executionAction,
            this.runId,
            scope,
          ),
        );
      }
      if (isExpectedGitStatusExecutionError(plugin, executionAction, error)) {
        console.log(
          formatDiagnosticLogLine("execution/tool", "transient-startup-miss", {
            runId: this.runId,
            sessionId: this.sessionId,
            plugin,
            action: executionAction,
            errorMessage:
              error instanceof Error ? error.message : String(error),
          }),
        );
      } else {
        console.error(
          formatDiagnosticLogLine("execution/tool", "threw", {
            runId: this.runId,
            sessionId: this.sessionId,
            plugin,
            action: executionAction,
            error: sanitizeUnknownError(error),
          }),
        );
      }
      throw error;
    }
  }

  /**
   * Execute with explicit user context for token retrieval
   * This overload allows specifying userId at execution time
   */
  async executeWithUser(
    userId: string,
    plugin: string,
    action: string,
    payload: Record<string, unknown>,
  ) {
    // Temporarily set userId for this execution
    const previousUserId = this.userId;
    this.userId = userId;

    try {
      return await this.execute(plugin, action, payload);
    } finally {
      // Restore previous userId
      this.userId = previousUserId;
    }
  }

  /**
   * Release the secure execution lease exactly once after the runtime has
   * settled the run. A missing session is observable terminal evidence: the
   * secure worker may already have expired or released it, but it is not a
   * reason to hide a release failure behind a catch-all.
   */
  /**
   * Fetch and decrypt GitHub token for a user
   * Tokens are stored encrypted in the canonical identity repository.
   */
  private async getGitHubToken(userId: string): Promise<string | null> {
    const authState = await this.getGitHubAuthState(userId);
    return authState?.token ?? null;
  }

  private async getGitHubAuthState(
    userId: string,
  ): Promise<GitHubAuthState | null> {
    try {
      const session = await getUserSessionByUserId(this.env, userId);
      if (!session?.encryptedToken) {
        console.log(
          formatDiagnosticLogLine("execution/github-auth", "session-missing", {
            runId: this.runId,
            sessionId: this.sessionId,
            userId,
          }),
        );
        return null;
      }

      const token = await decryptToken(
        session.encryptedToken,
        this.env.GITHUB_TOKEN_ENCRYPTION_KEY,
      );
      const persistedScopes = parseGitHubScopeList(session.githubScopes);

      console.log(
        formatDiagnosticLogLine("execution/github-auth", "token-ready", {
          runId: this.runId,
          sessionId: this.sessionId,
          userId,
          scopeCount: persistedScopes?.length ?? 0,
        }),
      );
      return {
        token,
        persistedScopes,
      };
    } catch (error) {
      console.error(
        formatDiagnosticLogLine("execution/github-auth", "token-failed", {
          runId: this.runId,
          sessionId: this.sessionId,
          userId,
          error: sanitizeUnknownError(error),
        }),
      );
      return null;
    }
  }

  private async prepareExecutionPayload(
    plugin: string,
    action: string,
    payload: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    if (plugin === "git" && (action === "git_commit" || action === "commit"))
      throw new Error("A live Native commit review is required.");
    const shouldInjectGitHubToken =
      plugin === "git" || plugin === "github" || plugin === "github_cli";
    if (!shouldInjectGitHubToken || !this.userId) {
      return payload;
    }

    const nextPayload = { ...payload };
    const authState = await this.getGitHubAuthState(this.userId);
    if (authState?.token) {
      nextPayload.token = authState.token;
      console.log(
        formatDiagnosticLogLine("execution/github-auth", "token-injected", {
          runId: this.runId,
          sessionId: this.sessionId,
          plugin,
          action,
        }),
      );
    }

    const scopeBoundary = resolveGitHubScopeBoundary({
      plugin,
      action,
      persistedScopes: authState?.persistedScopes ?? null,
    });
    if (scopeBoundary) {
      throw new Error(
        describeGitHubScopeBoundaryError(plugin, action, scopeBoundary),
      );
    }

    return nextPayload;
  }

  private async executeSecureTask(
    plugin: string,
    action: string,
    payload: Record<string, unknown>,
    options: ExecutionOptions | undefined,
    scope: SecureExecutionWorkspaceScope | undefined,
    operation: NativeExecutionOperation,
  ): Promise<SecureExecutionTaskResult> {
    options?.assertCanDispatch?.();
    const executionSession = await this.getExecutionSession(scope);
    if (plugin === "github" && action === "issue_get") {
      if (!this.issueOwner) throw new Error("GitHub issue owner required.");
      // Keep the original request even if connection cleanup fails after dispatch.
      let started: Promise<SecureExecutionTaskResult> | undefined;
      let issuedToken: string | undefined;
      const assertCurrent = options?.assertCanDispatch;
      if (!assertCurrent) throw new Error("GitHub issue approval required.");
      await withIssueAccess(this.env, this.issueOwner, this.runId, access => {
        if (access.binding !== options?.issueReadBinding) return;
        issuedToken = access.token;
        const expiresAtMs = Math.min(executionSession.expiresAt, access.expiresAtMs);
        started = this.dispatchSecureTask(plugin, action, { ...payload, token: access.token },
          { ...options, assertCanDispatch: () => assertCurrent(expiresAtMs) }, scope, operation, executionSession);
        void started.catch(() => undefined);
      });
      if (!started) throw new Error("GitHub issue access changed. Request approval again.");
      const response = await started;
      // Refresh between calls is safe. Do not release a page obtained with
      // a credential which was replaced or revoked while the call was open.
      const current = await withIssueAccess(this.env, this.issueOwner, this.runId, access =>
        access.binding === options?.issueReadBinding && access.token === issuedToken
          ? access.expiresAtMs : null);
      if (!current) throw new Error("GitHub issue access changed.");
      assertCurrent(current);
      return response;
    }
    return this.dispatchSecureTask(plugin, action, payload, options, scope, operation, executionSession);
  }

  private async dispatchSecureTask(
    plugin: string, action: string, payload: Record<string, unknown>,
    options: ExecutionOptions | undefined, scope: SecureExecutionWorkspaceScope | undefined,
    operation: NativeExecutionOperation, executionSession: SecureExecutionSessionHandle,
  ): Promise<SecureExecutionTaskResult> {
    const timeoutMs = resolveExecutionTimeoutMs(plugin, action);
    const borrowedLease = plugin === "git" ? this.executionSession.borrowedLease : undefined;
    const marked = executionSession.lease.executionDomainDigest !== undefined;
    const internalSecret = marked ? this.env.INTERNAL_RUNTIME_EVENT_SECRET?.trim() : undefined;
    if (marked && !internalSecret) {
      throw new Error("Internal runtime authentication is required for marked execution");
    }
    const taskId = createExecutionTaskId(plugin, action);
    const startedAt = Date.now();
    console.log(
      formatDiagnosticLogLine("execution/tool", "dispatching", {
        runId: this.runId,
        sessionId: this.sessionId,
        secureSessionId: executionSession.sessionId,
        taskId,
        plugin,
        action,
        timeoutMs,
      }),
    );
    try {
      // Acquisition/auth may have crossed the final drain seal. Recheck at
      // the actual creator boundary, with no await before the original fetch.
      if (options?.issueReadBinding) options.signal?.throwIfAborted();
      options?.assertCanDispatch?.();
      this.nativeExecutionLifetime.assertDispatchAllowed(operation);
      const original = this.env.SECURE_API.fetch(
        `http://internal/api/v1/execute?session=${encodeURIComponent(this.sessionId)}`,
        {
          method: "POST",
          ...(marked ? { redirect: "error" as const } : {}),
          headers: {
            Authorization: `Bearer ${executionSession.token}`,
            "Content-Type": "application/json",
            ...(internalSecret ? { "X-Internal-Runtime-Secret": internalSecret } : {}),
          },
          body: JSON.stringify({
            sessionId: executionSession.sessionId,
            borrowedLease,
            taskId,
            action: `${plugin}.execute`,
            params: {
              ...payload,
              runId: this.runId,
              action,
              workspaceScope: scope,
            },
            timeout: timeoutMs,
          }),
        },
      ).then(async response => {
        const outcome = await parseSecureExecutionResponse(response, async body => {
          const candidate = body && typeof body === "object" && "nativeCommandClosure" in body
            ? body.nativeCommandClosure : undefined;
          const closure = await this.executionSession.parseNativeClosure?.(candidate, taskId);
          this.nativeExecutionLifetime.recordClosure(operation, closure);
        });
        if (outcome) {
          if (outcome.taskId !== taskId || outcome.leaseId !== executionSession.lease.leaseId) {
            throw new SecureExecutionContractViolationError(
              "Secure execution response did not match the requested task and lease.",
              response.status,
            );
          }
          if (marked && outcome.status === "failure" && operation.closure?.state !== "settled") {
            throw new SecureExecutionContractViolationError(
              "Native tool failure did not include a settled command receipt.",
              response.status,
            );
          }
          operation.receivedResult = true;
        }
        return { response, outcome };
      });
      this.nativeExecutionLifetime.retainTransport(operation, original);
      const request = observeExecutionWithTimeout(original, timeoutMs);
      let removeCancellationListener = () => {};
      const signal = options?.signal;
      const cancellation = signal
        ? new Promise<never>((_, reject) => {
            const cancel = async () => {
              try {
                operation.cancelled = true;
                const originalCancel = this.executionSession.cancelTaskWithNativeClosure
                  ? this.executionSession.cancelTaskWithNativeClosure(taskId).then(result => {
                      this.nativeExecutionLifetime.recordClosure(operation, result.nativeCommandClosure);
                    })
                  : this.executionSession.cancelTask(taskId).then(() => undefined);
                this.nativeExecutionLifetime.retainTransport(operation, originalCancel);
                await originalCancel;
                reject(new DOMException("Run was cancelled", "AbortError"));
              } catch (error) {
                reject(error);
              }
            };
            if (signal.aborted) {
              void cancel();
              return;
            }
            const onAbort = () => void cancel();
            signal.addEventListener("abort", onAbort, { once: true });
            removeCancellationListener = () =>
              signal.removeEventListener("abort", onAbort);
          })
        : null;
      const observed = cancellation
        ? await (async () => {
            try {
              return await Promise.race([request, cancellation]);
            } finally {
              removeCancellationListener();
            }
          })()
        : await request;
      const { response: res, outcome: executionResult } = observed;
      if (!res.ok) {
        const expectedBootstrapMiss =
          executionResult &&
          isExpectedGitStatusBootstrapFailure(plugin, action, executionResult);
        const logHttpFailure = expectedBootstrapMiss
          ? console.log
          : console.error;
        logHttpFailure(
          formatDiagnosticLogLine(
            "execution/tool",
            expectedBootstrapMiss ? "http-warning" : "http-failed",
            {
              runId: this.runId,
              sessionId: this.sessionId,
              secureSessionId: executionSession.sessionId,
              taskId,
              plugin,
              action,
              httpStatus: res.status,
              elapsedMs: Date.now() - startedAt,
            },
          ),
        );
        if (executionResult) {
          if (executionResult.status === "sandbox_unavailable" && !marked && !borrowedLease) {
            options?.assertCanDispatch?.();
            try {
              await this.executionSession.recoverAfterSandboxLoss();
            } catch (recoveryError) {
              const recoveryFailure =
                recoveryError instanceof SecureExecutionSessionRecoveryError
                  ? {
                      code: recoveryError.code,
                      message: recoveryError.message,
                      retryable: recoveryError.retryable,
                    }
                  : {
                      code: "SANDBOX_RECOVERY_FAILED",
                      message:
                        "The task sandbox was lost and its isolated replacement could not be secured yet.",
                      retryable: true,
                    };
              console.error(
                formatDiagnosticLogLine(
                  "execution/lease",
                  "replacement-failed",
                  {
                    runId: this.runId,
                    sessionId: this.sessionId,
                    secureSessionId: executionSession.sessionId,
                    taskId,
                    error: options?.issueReadBinding ? "Issue recovery failed." : sanitizeUnknownError(recoveryError),
                  },
                ),
              );
              return {
                outcome: {
                  ...executionResult,
                  retryable: recoveryFailure.retryable,
                  error: {
                    code: recoveryFailure.code,
                    message: recoveryFailure.message,
                  },
                },
                httpStatus: 503,
              };
            }
          }
          return { outcome: executionResult, httpStatus: res.status };
        }
        throw new SecureExecutionContractViolationError(
          "Secure execution API returned an invalid failure payload",
          res.status,
        );
      }

      if (!executionResult) {
        throw new SecureExecutionContractViolationError(
          "Secure execution API returned an invalid success payload",
          res.status,
        );
      }
      if (executionResult.status !== "success") {
        throw new SecureExecutionContractViolationError(
          `Secure execution API returned ${executionResult.status} with HTTP ${res.status}`,
          res.status,
        );
      }
      if (options?.issueReadBinding) return { outcome: executionResult, httpStatus: res.status };
      console.log(
        formatDiagnosticLogLine("execution/tool", "completed", {
          runId: this.runId,
          sessionId: this.sessionId,
          secureSessionId: executionSession.sessionId,
          taskId,
          plugin,
          action,
          secureStatus: executionResult.status,
          errorCode: executionResult.error?.code,
          durationMs: executionResult.metrics?.duration,
          elapsedMs: Date.now() - startedAt,
        }),
      );
      return { outcome: executionResult, httpStatus: res.status };
    } catch (error) {
      if (options?.issueReadBinding) throw new Error("GitHub issue request failed.");
      console.error(
        formatDiagnosticLogLine("execution/tool", "failed", {
          runId: this.runId,
          sessionId: this.sessionId,
          secureSessionId: executionSession.sessionId,
          taskId,
          plugin,
          action,
          elapsedMs: Date.now() - startedAt,
          error: sanitizeUnknownError(error),
        }),
      );
      throw error;
    }
  }

  /** Bound by the session owner. GitHub calls never enter the signed shell transport. */
  pullRequestPort(repository: string): PullRequestPort {
    return async (command, signal) => {
      const auth = this.userId && await this.getGitHubAuthState(this.userId);
      if (!auth || !auth.persistedScopes?.some(scope => scope === "repo" || scope === "public_repo"))
        throw new Error("GitHub repository access required");
      return JSON.stringify(await runPullRequestAction(auth.token, repository, command, signal));
    };
  }

  private async executeGitCreatePullRequest(
    payload: Record<string, unknown>,
    scope: SecureExecutionWorkspaceScope | undefined,
  ): Promise<LegacyExecutionResult> {
    try {
      const request = parseGitPullRequestPayload(payload);
      const token =
        readString(payload.token) ??
        (this.userId ? await this.getGitHubToken(this.userId) : null);
      if (!token) {
        return {
          success: false,
          error: "Authenticate with GitHub before creating a pull request.",
        };
      }

      const gitStatusResult = await this.execute(
        "git",
        "git_status",
        {},
        { scope },
      );
      if (!gitStatusResult.success || !gitStatusResult.output) {
        return gitStatusResult;
      }

      const status = parseGitStatusOutput(gitStatusResult.output);
      assertPullRequestWorkspaceBinding(status, request.owner, request.repo);
      const head = status.branch.trim();
      if (head.length === 0) {
        return {
          success: false,
          error:
            "Git status did not return an active branch for pull request creation.",
        };
      }

      const client = new GitHubAPIClient(token);
      const base =
        request.base ??
        (await client.getRepository(request.owner, request.repo))
          .default_branch;
      const pullRequest = await client.createPullRequest(
        request.owner,
        request.repo,
        {
          title: request.title,
          body: request.body,
          draft: request.draft,
          head,
          base,
        },
        status.gitAvailable ? status.headSha ?? null : null,
      );

      return {
        success: true,
        output: `Created ${pullRequest.draft ? "draft " : ""}pull request #${pullRequest.number}: ${pullRequest.html_url}`,
      };
    } catch (error) {
      return {
        success: false,
        error:
          error instanceof PullRequestStateError
            ? error.message
            : "PR creation could not be confirmed. Verify GitHub access, branch state and existing PRs.",
      };
    }
  }

  private async getExecutionSession(
    scope: SecureExecutionWorkspaceScope | undefined,
  ) {
    if (scope && !sameWorkspaceScope(scope, this.workspaceScope)) {
      throw new Error(
        "Execution workspace scope must match the server-owned run scope.",
      );
    }
    return await this.executionSession.acquire();
  }
}

function normalizeExecutionAction(plugin: string, action: string): string {
  if (plugin !== "git") {
    return action;
  }
  return toCanonicalGitExecutionAction(action);
}

function resolveExecutionTimeoutMs(plugin: string, action: string): number {
  if (plugin !== "git") {
    return DEFAULT_EXECUTION_TIMEOUT_MS;
  }

  if (action === "git_status") {
    return GIT_STATUS_TIMEOUT_MS;
  }

  return GIT_MUTATION_TIMEOUT_MS;
}

function createExecutionTaskId(plugin: string, action: string): string {
  return `${plugin}-${action}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

async function parseSecureExecutionResponse(
  response: Awaited<ReturnType<Env["SECURE_API"]["fetch"]>>,
  onBody?: (body: unknown) => Promise<void>,
): Promise<SecureExecutionTaskResponse | null> {
  const text = await response.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }

  await onBody?.(body);
  const outcome = parseSecureExecutionOutcome(body);
  if (outcome && !response.ok && outcome.status !== "success") {
    return outcome;
  }
  if (outcome && response.ok && outcome.status === "success") {
    return outcome;
  }
  if (outcome && response.ok) {
    throw new SecureExecutionContractViolationError(
      `Secure execution API returned ${outcome.status} with HTTP ${response.status}`,
      response.status,
    );
  }
  return null;
}

function toLegacyExecutionResult(
  result: SecureExecutionTaskResult,
  context: Parameters<SecureRuntimeFailureMapper["toRuntimeFailure"]>[2],
): LegacyExecutionResult {
  if (result.outcome.status === "success") {
    return {
      success: true,
      status: result.outcome.status,
      output: result.outcome.output ?? "",
      metrics: result.outcome.metrics,
    };
  }

  const error =
    result.outcome.error ??
    createFallbackSecureExecutionError(
      result.outcome.status,
      result.outcome.output,
    );
  const runtimeFailure = secureRuntimeFailureMapper.toRuntimeFailure(
    result.outcome,
    result.httpStatus,
    context,
  );
  return {
    success: false,
    status: result.outcome.status,
    error,
    metrics: result.outcome.metrics,
    ...toRuntimeToolFailureBridge(runtimeFailure),
  };
}

function toContractViolationExecutionResult(
  error: SecureExecutionContractViolationError,
  context: Parameters<SecureRuntimeFailureMapper["toContractViolation"]>[2],
): LegacyExecutionResult {
  const runtimeFailure = secureRuntimeFailureMapper.toContractViolation(
    error.httpStatus,
    error.message,
    context,
  );
  return {
    success: false,
    error: {
      code: "SECURE_EXECUTION_CONTRACT_VIOLATION",
      message: error.message,
    },
    ...toRuntimeToolFailureBridge(runtimeFailure),
  };
}

function toRuntimeToolFailureBridge(
  runtimeFailure: ProtocolError,
): Pick<
  LegacyExecutionResult,
  "title" | "output" | "metadata" | "diagnostics" | "truncated"
> {
  return {
    title: "Secure execution",
    // The tool registry requires a string output to preserve typed metadata.
    output: runtimeFailure.message,
    metadata: { success: false, runtimeFailure },
    diagnostics: [{ severity: "error", message: runtimeFailure.message }],
    truncated: false,
  };
}

function createSecureExecutionFailureContext(
  plugin: string,
  action: string,
  runId: string,
  scope: SecureExecutionWorkspaceScope | undefined,
): Parameters<SecureRuntimeFailureMapper["toRuntimeFailure"]>[2] {
  return {
    plugin,
    action,
    runId,
    workspaceScope: scope
      ? {
          threadId: scope.threadId,
          turnId: scope.turnId,
          runAttemptId: scope.runAttemptId,
          workspaceId: scope.workspaceId,
          root: scope.root,
        }
      : undefined,
  };
}

function sameWorkspaceScope(
  left: SecureExecutionWorkspaceScope,
  right: SecureExecutionWorkspaceScope,
): boolean {
  return (
    left.runId === right.runId &&
    left.threadId === right.threadId &&
    left.turnId === right.turnId &&
    left.runAttemptId === right.runAttemptId &&
    left.workspaceId === right.workspaceId &&
    left.root === right.root
  );
}

function createFallbackSecureExecutionError(
  status: Exclude<SecureExecutionStatus, "success">,
  output: string | undefined,
): SecureExecutionError {
  return {
    code: `EXECUTION_${status.toUpperCase()}`,
    message: output ?? `Task execution ended with status '${status}'`,
  };
}

function readLegacyExecutionErrorMessage(
  error: LegacyExecutionResult["error"],
): string | undefined {
  if (typeof error === "string") {
    return error;
  }
  return error?.message;
}

function logExecutionFailure(
  runId: string,
  sessionId: string,
  plugin: string,
  action: string,
  result: Pick<SecureExecutionTaskResponse, "status" | "error">,
): void {
  if (result.status === "success") {
    return;
  }

  if (isGitStatusFailure(plugin, action)) {
    const message = isExpectedGitStatusBootstrapFailure(plugin, action, result)
      ? "expected bootstrap miss"
      : "status check failed";
    console.log(
      formatDiagnosticLogLine("execution/tool", "result-warning", {
        runId,
        sessionId,
        plugin,
        action,
        warning: message,
        secureStatus: result.status,
        errorCode: result.error?.code,
        errorMessage: result.error?.message,
      }),
    );
    return;
  }

  console.error(
    formatDiagnosticLogLine("execution/tool", "result-failed", {
      runId,
      sessionId,
      plugin,
      action,
      secureStatus: result.status,
      errorCode: result.error?.code,
      errorMessage: result.error?.message,
      errorDetails: result.error?.details,
    }),
  );
}

function isGitStatusFailure(plugin: string, action: string): boolean {
  return plugin === "git" && action === "git_status";
}

function isExpectedGitStatusBootstrapFailure(
  plugin: string,
  action: string,
  result: Pick<SecureExecutionTaskResponse, "status" | "error">,
): boolean {
  if (plugin !== "git" || action !== "git_status") {
    return false;
  }

  const message = result.error?.message ?? "";
  return isExpectedGitStatusMessage(message);
}

function isExpectedGitStatusExecutionError(
  plugin: string,
  action: string,
  error: unknown,
): boolean {
  if (plugin !== "git" || action !== "git_status") {
    return false;
  }
  const message = error instanceof Error ? error.message : String(error);
  return isExpectedGitStatusMessage(message);
}

function isExpectedGitStatusMessage(message: string): boolean {
  return (
    /not a git repository/i.test(message) ||
    /sandboxerror:\s*http error!\s*status:\s*5\d\d/i.test(message) ||
    /http error!\s*status:\s*5\d\d/i.test(message) ||
    /failed with http 5\d\d/i.test(message) ||
    /service unavailable/i.test(message) ||
    /network connection lost/i.test(message) ||
    /failed to fetch/i.test(message) ||
    /timed out/i.test(message) ||
    /econnrefused/i.test(message) ||
    /upstream connect error/i.test(message) ||
    /couldn't find a local dev session/i.test(message) ||
    /entrypoint of service .* to proxy to/i.test(message)
  );
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : undefined;
}

function parseGitPullRequestPayload(payload: Record<string, unknown>): {
  owner: CreatePullRequestFromRunPayload["owner"];
  repo: CreatePullRequestFromRunPayload["repo"];
  title: CreatePullRequestFromRunPayload["title"];
  body?: CreatePullRequestFromRunPayload["body"];
  base?: CreatePullRequestFromRunPayload["base"];
  draft?: boolean;
} {
  const owner = readString(payload.owner);
  const repo = readString(payload.repo);
  const title = readString(payload.title);
  const body = readString(payload.body);
  const base = readString(payload.base);

  if (!owner || !repo || !title) {
    throw new Error("Pull request creation requires owner, repo, and title.");
  }

  if (payload.draft !== undefined && typeof payload.draft !== "boolean") {
    throw new Error("Draft must be a boolean.");
  }
  return { owner, repo, title, body, base, draft: payload.draft };
}

function parseGitStatusOutput(output: string): GitStatusResponse {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    throw new Error(
      "Git status did not return a valid workspace state for pull request creation.",
    );
  }

  const parsedRecord = parsed as Record<string, unknown>;
  if (
    !parsed ||
    typeof parsed !== "object" ||
    typeof parsedRecord.branch !== "string" ||
    typeof parsedRecord.gitAvailable !== "boolean"
  ) {
    throw new Error(
      "Git status did not return a valid workspace state for pull request creation.",
    );
  }

  const status = parsed as GitStatusResponse;
  return status;
}

function assertPullRequestWorkspaceBinding(
  status: GitStatusResponse,
  owner: CreatePullRequestFromRunPayload["owner"],
  repo: CreatePullRequestFromRunPayload["repo"],
): void {
  if (!status.gitAvailable) {
    throw new Error("Git workspace is not ready for pull request creation.");
  }

  const expectedRepoIdentity = `github.com/${owner}/${repo}`.toLowerCase();
  if (!status.repoIdentity || status.repoIdentity !== expectedRepoIdentity) {
    throw new Error(
      "Workspace repository binding does not match the selected GitHub repository for this pull request.",
    );
  }
}
