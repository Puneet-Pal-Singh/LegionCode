import { isDelegatedChat } from "../services/chat/ChatExecutionStrategy";
import { verifyHostedHarnessAdmission } from "../integration/app-server/HostedHarnessAdmission";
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
  if (body.reviewAfterBuild && (delegated || body.mode !== "build" || body.handoffContext ||
      !body.expectedCredentialId || body.identity.revisionOfTurnId || body.identity.continuationOfTurnId)) {
    throw new DomainError("INVALID_REVIEWED_BUILD",
      "A reviewed build requires a new Native build with a confirmed account.", 409, false, correlationId);
  }
  if (body.handoffContext && (!body.expectedCredentialId ||
      body.identity.revisionOfTurnId || body.identity.continuationOfTurnId)) {
    throw new DomainError(
      "NATIVE_HANDOFF_INVALID",
      "A Native handoff requires a new prompt and a confirmed provider account.",
      409,
      false,
      correlationId,
    );
  }
  if (delegated && body.expectedCredentialId !== undefined) {
    throw new DomainError(
      "NATIVE_CREDENTIAL_CONFLICT",
      "Delegated turns cannot use a native provider account.",
      409,
      false,
      correlationId,
    );
  }
  if (!delegated) validateWithSchema(
    { providerId: body.providerId, modelId: body.modelId },
    ChatProviderSelectionSchema,
    correlationId,
  );
  const imageInput = validateChatImageInput(body, correlationId);
  if (body.handoffContext && imageInput.messages.some(message =>
    Array.isArray(message.content) && message.content.some(part => part.type !== "text"))) {
    throw new DomainError("NATIVE_HANDOFF_INVALID", "Handoffs support text only.", 409, false, correlationId);
  }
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
    body.harnessSelection = await verifyHostedHarnessAdmission({
      env, ...executionScope, sessionId, runId, identity: body.identity, capture: body.harnessSelection,
      request: req, productMode: body.productMode,
      correlationId,
    });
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
