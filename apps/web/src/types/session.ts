import type { HostedSession } from "@legioncode/sdk";
import type { RunMode } from "@repo/shared-types";
import type { ChatTitleSource as SharedChatTitleSource } from "@repo/shared-types";

export type ChatTitleSource = SharedChatTitleSource;

/**
 * Session Type Definitions
 *
 * Core session model for M1.3 multi-session support.
 * Follows SOLID principles: Single Responsibility for session state.
 *
 * @module types/session
 */

/**
 * Session status enum
 * Tracks the lifecycle state of a session and its active run
 */
export type SessionStatus =
  | "idle"
  | "running"
  | "waiting_for_approval"
  | "completed"
  | "paused"
  | "failed";

/**
 * AgentSession - Main session container
 *
 * A session represents a UI task container with one or more runs.
 * Each session has:
 * - An ID for UI identification
 * - One active run (current execution context)
 * - A list of all run IDs tied to this session
 * - Session-scoped metadata (name, repository, status)
 *
 * A persisted conversation may have no current execution attempt. In that
 * case `activeRunId` is null and `runIds` may be empty; the session still
 * identifies a readable durable transcript.
 */
export interface AgentSession {
  dispatch?: HostedSession["dispatch"];
  hostedWorker?: HostedSession;
  /** Unique session identifier (UI-level) */
  id: string;

  /** Server-owned hosted workspace identity; null when the session is unbound. */
  workspaceId?: string | null;

  /** Server-owned thread identity; null when no thread has been bound. */
  threadId?: string | null;

  /** Session display name */
  name: string;

  /** Whether the current title is generated or user-authored */
  titleSource: ChatTitleSource;

  /** Server-owned title projection metadata. */
  titleVersion?: number;
  titleStatus?: "pending" | "ready" | "failed";
  /** Local acknowledgement state for optimistic conversation creation. */
  persistenceStatus?: "saving" | "saved" | "failed";
  lastTerminalTurnId?: string | null;
  writer?: HostedSession["writer"];
  lastTerminalTurn?: HostedSession["lastTerminalTurn"];
  waitingForInputTurnId?: HostedSession["waitingForInputTurnId"];
  activityContext?: HostedSession["activityContext"];
  activityReview?: HostedSession["activityReview"];
  lastAcknowledgedTerminalTurnId?: string | null;

  /** Repository this session is tied to, if one has been selected */
  repository: string | null;

  /** Active run ID within this session (execution context) */
  activeRunId: string | null;

  /** Latest server-admitted run retained for historical workflow recovery. */
  latestRunId?: string | null;

  /** All run IDs associated with this session (for multi-run support) */
  runIds: string[];

  /** Current session status */
  status: SessionStatus;

  /** ISO timestamp when this session was pinned */
  pinnedAt: string | null;

  /** ISO timestamp when this session was archived */
  archivedAt: string | null;

  /** Explicit product mode selected for this session */
  mode: RunMode;

  /** ISO timestamp when this session was created */
  createdAt: string;

  /** ISO timestamp of last update */
  updatedAt: string;
}

/**
 * SetupSessionState
 *
 * Lightweight shell-scoped setup context used before the first repo-backed
 * session exists. It carries only local shell identity and timestamps.
 */
export interface SetupSessionState {
  /** Unique setup session identifier for client-side shell state */
  id: string;

  /** Marker for setup-only state */
  kind: "setup";

  /** ISO timestamp when setup scope was created */
  createdAt: string;

  /** ISO timestamp of last update */
  updatedAt: string;
}

/**
 * Read-only legacy repository/branch preference tied to a session.
 * A branch applies only after its repository matches the canonical context.
 */
export interface SessionGitHubContext {
  repoOwner: string;
  repoName: string;
  fullName: string;
  branch: string;
}
