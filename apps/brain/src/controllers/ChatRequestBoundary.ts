import { isDelegatedChat } from "../services/chat/ChatExecutionStrategy";
import { verifyHostedHarnessAdmission } from "../integration/app-server/HostedHarnessAdmission";
import { composeHostedHarnessOperations } from "../integration/app-server/HostedHarnessOperations";
import type { Env } from "../types/ai";
import { DomainError } from "../domain/errors";
import { parseRequestBody, validateWithSchema } from "../http/validation";
import { extractIdentifiers } from "./chat-request-helpers";
import {
  resolveExecutionScope,
  type ExecutionScope,
} from "./chat-runtime-helpers";
import {
  validateChatImageInput,
  type ChatImageInputState,
} from "../services/chat/ChatImageInputPolicy";
import {
  ChatRequestBodySchema,
  type ChatRequestBody,
} from "@repo/platform-protocol";
import { ChatProviderSelectionSchema } from "../schemas/provider";
import type { UserSessionRecord } from "../services/AuthService";

export interface AuthenticatedChatRequest extends ExecutionScope {
  body: ChatRequestBody;
  correlationId: string;
  sessionId: string;
  runId: string;
  imageInput: ChatImageInputState;
  identity: NonNullable<ChatRequestBody["identity"]>;
}

/** Parses the public chat envelope and binds it to its authorized turn scope. */
export async function parseAuthenticatedChatRequest(
  req: Request,
  env: Env,
  correlationId: string,
): Promise<AuthenticatedChatRequest> {
  return bindAuthenticatedChatRequest(
    req,
    env,
    await parseRequestBody(req, correlationId),
    correlationId,
  );
}

/** Validates a parsed chat body and binds it to the actual authorized request scope. */
export async function bindAuthenticatedChatRequest(
  req: Request,
  env: Env,
  input: unknown,
  correlationId: string,
  verifiedPrincipal?: { userId: string; session: UserSessionRecord },
): Promise<AuthenticatedChatRequest> {
  const body = validateWithSchema<ChatRequestBody>(
    input,
    ChatRequestBodySchema,
    correlationId,
  );
  const { sessionId, runId } = extractIdentifiers(body, correlationId);
  if (!body.identity) {
    throw new DomainError(
      "TURN_BOOTSTRAP_REQUIRED",
      "A server-issued turn bootstrap is required before chat execution.",
      428,
      false,
      correlationId,
    );
  }

  const delegated = isDelegatedChat(body, correlationId);
  if (!delegated) validateWithSchema(
    { providerId: body.providerId, modelId: body.modelId },
    ChatProviderSelectionSchema,
    correlationId,
  );
  const imageInput = validateChatImageInput(body, correlationId);
  const executionScope = await resolveExecutionScope(
    req,
    env,
    runId,
    correlationId,
    verifiedPrincipal,
    sessionId,
  );
  if (body.identity.workspaceId !== executionScope.workspaceId) {
    throw new DomainError(
      "TURN_SCOPE_MISMATCH",
      "Turn bootstrap identity does not match the authorized workspace scope.",
      409,
      false,
      correlationId,
    );
  }

  if (body.harnessSelection) {
    await verifyHostedHarnessAdmission({
      env, ...executionScope, sessionId, runId, identity: body.identity, capture: body.harnessSelection,
      operations: composeHostedHarnessOperations(req, env, executionScope.userId, env.APP_SERVER_ENVIRONMENT_ID ?? null),
      correlationId,
    });
    // The current hosted submitter only admits Native. Never drop a captured
    // selection and then fall through to a different model or billing route.
    if (delegated) throw new DomainError("HARNESS_EXECUTION_UNAVAILABLE",
      "Hosted harness execution is unavailable for this environment.", 503, false, correlationId);
  }

  return {
    body,
    correlationId,
    sessionId,
    runId,
    imageInput,
    ...executionScope,
    identity: body.identity,
  };
}
