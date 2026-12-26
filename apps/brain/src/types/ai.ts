// apps/brain/src/types/ai.ts
import type {
  Ai,
  DurableObjectNamespace,
  Fetcher,
  KVNamespace,
  R2Bucket,
} from "@cloudflare/workers-types";
import type {
  ArtifactRepository,
  ContextRepository,
  IdentitySessionRepository,
  MemoryEventRepository,
  PermissionRepository,
  RunRepository,
  TurnAdmissionRepository,
  TranscriptRepository,
  ThreadTitleRepository,
  WorkspaceRepository,
  LifecycleEventStore,
  TaskWorkspaceRepository,
  SessionReadReceiptRepository,
  ThreadInputRepository,
} from "@repo/persistence";
import type { HookDefinitionRepository } from "../services/hooks/HookDefinitionRepository";

export interface HyperdriveBinding {
  connectionString: string;
}

export interface Env {
  /** Trusted placement identity; never supplied by a chat or harness capture. */
  APP_SERVER_ENVIRONMENT_ID?: string;
  // Existing bindings
  AI: Ai;
  SECURE_API: Fetcher;
  CLOUD_SSH_GATEWAY?: Fetcher;
  NATIVE_CHECKOUT_MODE?: "signed";

  EDIT_ARTIFACTS?: R2Bucket;
  CHAT_IMAGE_AUTO_RESIZE?: "true" | "false";
  CHAT_IMAGE_MAX_WIDTH?: string;
  CHAT_IMAGE_MAX_HEIGHT?: string;
  CHAT_IMAGE_MAX_BASE64_BYTES?: string;
  CHAT_IMAGE_MAX_DECODE_PIXELS?: string;
  HYPERDRIVE?: HyperdriveBinding;
  DATABASE_MIGRATIONS_MODE?: "auto" | "manual";
  AUTH_IDENTITY_REPOSITORY?: IdentitySessionRepository;
  AUTH_WORKSPACE_REPOSITORY?: WorkspaceRepository;
  AUTH_TRANSCRIPT_REPOSITORY?: TranscriptRepository;
  AUTH_SESSION_READ_RECEIPT_REPOSITORY?: SessionReadReceiptRepository;
  AUTH_THREAD_TITLE_REPOSITORY?: ThreadTitleRepository;
  AUTH_RUN_REPOSITORY?: RunRepository;
  AUTH_TURN_ADMISSION_REPOSITORY?: TurnAdmissionRepository;
  AUTH_THREAD_INPUT_REPOSITORY?: ThreadInputRepository;
  AUTH_MEMORY_EVENT_REPOSITORY?: MemoryEventRepository;
  AUTH_CONTEXT_REPOSITORY?: ContextRepository;
  AUTH_PERMISSION_REPOSITORY?: PermissionRepository;
  AUTH_ARTIFACT_REPOSITORY?: ArtifactRepository;
  AUTH_LIFECYCLE_EVENT_STORE?: LifecycleEventStore;
  AUTH_TASK_WORKSPACE_REPOSITORY?: TaskWorkspaceRepository;
  AUTH_HOOK_DEFINITION_REPOSITORY?: HookDefinitionRepository;
  INTERNAL_RUNTIME_EVENT_SECRET?: string;

  // ✅ New Keys required for Vercel AI SDK
  GOOGLE_GENERATIVE_AI_API_KEY?: string;
  ANTHROPIC_API_KEY?: string;
  GROQ_API_KEY?: string;
  OPENROUTER_API_KEY?: string;
  AXIS_OPENROUTER_API_KEY?: string;
  AXIS_DAILY_LIMIT?: string;
  OPENAI_API_KEY?: string;
  SYSTEM_PROMPT?: string;

  // ✅ LLM Provider Configuration (Phase 3.1)
  LLM_PROVIDER?: string;
  DEFAULT_MODEL?: string;
  LITELLM_BASE_URL?: string;
  COST_UNKNOWN_PRICING_MODE?: "warn" | "block";
  COST_FAIL_ON_UNSEEDED_PRICING?: "true" | "false";
  MAX_RUN_BUDGET?: string;
  MAX_SESSION_BUDGET?: string;

  // ✅ GitHub OAuth & Session Management
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_REDIRECT_URI?: string;
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
  GITHUB_REDIRECT_URI: string;
  GITHUB_TOKEN_ENCRYPTION_KEY: string;
  DESKTOP_GITHUB_PUBLICATION_APP_ID?: string;
  DESKTOP_GITHUB_PUBLICATION_APP_PRIVATE_KEY?: string;
  DESKTOP_GITHUB_PUBLICATION_CUSTODY_KEY?: string;
  DESKTOP_GITHUB_PUBLICATION_CUSTODY?: DurableObjectNamespace;
  BYOK_CREDENTIAL_ENCRYPTION_KEY?: string;
  BYOK_CREDENTIAL_ENCRYPTION_KEY_VERSION?: string;
  BYOK_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS?: string;
  BYOK_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS_VERSION?: string;
  BYOK_VALIDATE_LIVE_ENABLED?: "true" | "false";
  BYOK_VALIDATE_LIVE_TIMEOUT_MS?: string;
  BYOK_CONNECT_RATE_LIMIT_MAX?: string;
  BYOK_CONNECT_RATE_LIMIT_WINDOW_SECONDS?: string;
  BYOK_VALIDATE_RATE_LIMIT_MAX?: string;
  BYOK_VALIDATE_RATE_LIMIT_WINDOW_SECONDS?: string;
  SESSION_SECRET: string;
  DESKTOP_APP_ORIGIN?: string;
  AGENTS_ORIGIN?: string;
  FRONTEND_URL: string;
  PRIVATE_ALPHA_ACCESS_MODE?: "open" | "allowlist";
  PRIVATE_ALPHA_GITHUB_LOGINS?: string;
  PRIVATE_ALPHA_WAITLIST_URL?: string;
  CORS_ALLOWED_ORIGINS?: string;
  CORS_ALLOW_DEV_ORIGINS?: "true" | "false";
  FEATURE_FLAG_CHAT_AGENTIC_LOOP_V1?: "true" | "false" | "1" | "0";
  FEATURE_FLAG_CHAT_REVIEWER_PASS_V1?: "true" | "false" | "1" | "0";
  FEATURE_FLAG_GH_CLI_LANE_ENABLED?: "true" | "false" | "1" | "0";
  FEATURE_FLAG_GH_CLI_CI_ENABLED?: "true" | "false" | "1" | "0";
  FEATURE_FLAG_GH_CLI_PR_COMMENT_ENABLED?: "true" | "false" | "1" | "0";
  LAUNCH_EMERGENCY_SHUTOFF_MODE?: "off" | "block_runs";
  RUN_SUBMISSION_RATE_LIMIT_MAX?: string;
  RUN_SUBMISSION_RATE_LIMIT_WINDOW_SECONDS?: string;
  MUTATION_RUN_SUBMISSION_RATE_LIMIT_MAX?: string;
  MUTATION_RUN_SUBMISSION_RATE_LIMIT_WINDOW_SECONDS?: string;
  ACTIVE_EXPENSIVE_RUNS_PER_SESSION_MAX?: string;
  ACTIVE_EXPENSIVE_RUNS_PER_USER_MAX?: string;
  ACTIVE_EXPENSIVE_RUNS_PER_WORKSPACE_MAX?: string;
  ACTIVE_EXPENSIVE_RUNS_ANONYMOUS_MAX?: string;
  CLOUDFLARE_SANDBOX_MAX_CONCURRENT_RUNS?: string;
  ACTIVE_EXPENSIVE_RUN_LEASE_TTL_SECONDS?: string;

  // Service URLs (environment-driven, not hardcoded)
  MUSCLE_BASE_URL?: string;

  // KV Namespace for sessions
  SESSIONS: KVNamespace;

  // Durable Object binding for RunEngine runtime state
  RUN_ENGINE_RUNTIME: DurableObjectNamespace;
  HARNESS_TEAM_RUNTIME?: DurableObjectNamespace;
  RUN_ADMISSION_LIMITER?: DurableObjectNamespace;

  // Environment
  NODE_ENV?: string;
  ENVIRONMENT?: string;
}

// export interface Env {
//   AI: Ai;
//   SECURE_API: Fetcher;
// }

export type MessageRole = "system" | "user" | "assistant" | "tool";

export interface ChatMessage {
  role: MessageRole;
  content: string;
  tool_calls?: ToolCall[];
  tool_call_id?: string; // Required for role: 'tool'
  name?: string; // Optional: name of the tool
}

export interface Tool {
  name: string;
  description: string;
  parameters: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: unknown;
}

export interface AgentResult {
  modelId: string;
  modelName: string;
  content: string;
  toolCalls?: ToolCall[];
}
