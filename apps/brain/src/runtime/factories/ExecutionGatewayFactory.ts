/**
 * ExecutionGatewayFactory - Assemble final runtime dependencies.
 *
 * Single Responsibility: Compose all factory outputs into final RunEngineDependencies.
 * Orchestrates LLM gateway, budgeting, agents, and session memory assembly.
 */

import type {
  RunEngineDependencies,
  AgentType,
  IAgent,
  LLMGateway,
} from "@legioncode/execution-engine/runtime";
import type { Env } from "../../types/ai";
import { buildLLMGateway } from "./LLMRuntimeFactory";
import type { NativeProviderCredentialContext } from "../../services/providers/NativeProviderCredentialResolver";
import { buildPricingAndBudgeting } from "./BudgetingFactory";
import { resolveAgent } from "./AgentFactory";
import { buildSessionMemoryClient } from "./SessionMemoryFactory";
import type { ExecuteRunPayload } from "../parsing/ExecuteRunPayloadSchema";
import { WorkspaceBootstrapService } from "../services/WorkspaceBootstrapService";
import { ExecutionService } from "../../services/ExecutionService";
import { getUserSessionByUserId } from "../../services/AuthService";
import type { IssuedTaskCheckout } from "../task-workspaces/TaskCheckoutIssuer";

/**
 * Build complete runtime dependencies for RunEngine execution.
 *
 * Assembles:
 * - LLM gateway with AI service
 * - Cost tracking and budgeting
 * - Resolved agent
 * - Session memory client
 *
 * @param ctx - Durable Object state context
 * @param env - Cloudflare environment
 * @param payload - Execute run payload with parameters
 * @param options - Execution options (strict mode, etc.)
 * @returns { agent, runEngineDeps }
 */
export function buildRuntimeDependencies(
  ctx: unknown,
  env: Env,
  payload: ExecuteRunPayload,
  options: {
    strict?: boolean;
    issuedTaskCheckout: IssuedTaskCheckout | null;
    pullRequestRepository?: string;
    nativeProviderCredentials?: NativeProviderCredentialContext;
  },
): {
  agent: IAgent | undefined;
  runEngineDeps: RunEngineDependencies;
  bindBuildGuard: ReturnType<typeof buildLLMGateway>["bindBuildGuard"];
  drainProviderRequests: () => Promise<void>;
} {
  if (!options.nativeProviderCredentials) {
    throw new Error("Native runtime dependencies require the claimed provider binding");
  }
  // Build pricing/budgeting first
  const budgetingComponents = buildPricingAndBudgeting(ctx, env);

  // Build LLM runtime with shared budgeting components
  const { llmRuntimeService, llmGateway, bindBuildGuard, drainProviderRequests } = buildLLMGateway(
    env,
    {
      runId: payload.runId,
      userId: payload.userId,
      workspaceId: payload.workspaceId,
    },
    payload.input.providerId,
    budgetingComponents,
    options.nativeProviderCredentials,
    payload.input.modelId,
  );

  // Destructure pricing/budgeting components for return object
  const {
    pricingRegistry,
    costLedger,
    costTracker,
    budgetManager,
    pricingResolver,
  } = budgetingComponents;

  // Build session memory client
  const sessionMemoryClient = payload.userId
    ? buildSessionMemoryClient(env, payload.userId, payload.sessionId)
    : undefined;
  const baseDependencies: RunEngineDependencies = {
    aiService: llmRuntimeService, llmGateway, costLedger, costTracker,
    pricingRegistry, pricingResolver, budgetManager, sessionMemoryClient,
    hasGitHubAuth: async ({ userId }) => hasGitHubTokenForUser(env, userId ?? payload.userId),
  };
  if (options.issuedTaskCheckout === null) {
    return { agent: undefined, runEngineDeps: baseDependencies, bindBuildGuard, drainProviderRequests };
  }

  // Resolve agent with strict policy
  const identity = payload.identity;
  if (!identity) {
    throw new Error(
      "A server-issued turn bootstrap is required before execution",
    );
  }
  const workspaceScope = options.issuedTaskCheckout.workspaceScope;

  const executionService = new ExecutionService(
    env,
    payload.sessionId,
    payload.runId,
    payload.userId,
    workspaceScope,
    options.issuedTaskCheckout.executionSession,
  );

  const agent = resolveAgent(
    env,
    llmGateway,
    payload.sessionId,
    payload.runId,
    payload.userId,
    payload.input.agentType,
    workspaceScope,
    {
      strict: options.strict ?? true,
      correlationId: payload.correlationId,
    },
    executionService,
  );

  const workspaceBootstrapper = WorkspaceBootstrapService.fromEnv(
    env,
    payload.sessionId,
    payload.runId,
    payload.userId,
    workspaceScope,
    executionService,
    {
      authorizedCommitId: options.issuedTaskCheckout.authorizedCommitId,
      workingBranch: options.issuedTaskCheckout.checkout.workingBranch,
    },
  );

  return {
    agent,
    runEngineDeps: {
      ...baseDependencies, workspaceBootstrapper,
      pullRequests: options.pullRequestRepository
        ? executionService.pullRequestPort(options.pullRequestRepository) : undefined,
    },
    bindBuildGuard, drainProviderRequests,
  };
}

async function hasGitHubTokenForUser(
  env: Env,
  userId: string | undefined,
): Promise<boolean> {
  if (!userId) {
    return false;
  }

  try {
    const session = await getUserSessionByUserId(env, userId);
    return hasEncryptedTokenShape(session?.encryptedToken);
  } catch (error) {
    console.warn(
      `[runtime/deps] Failed to resolve GitHub auth availability: ${String(error)}`,
    );
    return false;
  }
}

function hasEncryptedTokenShape(value: unknown): boolean {
  if (!value || typeof value !== "object") {
    return false;
  }

  const record = value as { ciphertext?: unknown; iv?: unknown };
  return (
    typeof record.ciphertext === "string" &&
    record.ciphertext.length > 0 &&
    typeof record.iv === "string" &&
    record.iv.length > 0
  );
}
