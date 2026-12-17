import type { TurnId } from "@repo/platform-protocol";

export interface SessionTerminalTurn {
  turnId: TurnId;
  finishedAt: string;
  outcome: "completed" | "failed" | "stopped";
}

export interface SessionActivityReview {
  turnId: TurnId;
  settledAt: string;
}

export interface SessionReadState {
  sessionId: string;
  lastTerminalTurnId: TurnId | null;
  lastAcknowledgedTerminalTurnId: TurnId | null;
  acknowledgedAt: string | null;
  lastTerminalTurn?: SessionTerminalTurn | null;
  activityReview?: SessionActivityReview | null;
}

export interface SessionReadReceipt {
  sessionId: string;
  viewerId: string;
  lastAcknowledgedTerminalTurnId: TurnId;
  acknowledgedAt: string;
}

export interface AcknowledgeSessionReadReceiptInput {
  sessionId: string;
  viewerId: string;
  terminalTurnId: TurnId;
  acknowledgedAt: string;
}

export interface SetSessionActivityReviewInput {
  sessionId: string;
  viewerId: string;
  terminalTurnId: TurnId;
  settled: boolean;
  settledAt: string;
}

export interface SessionReadStateOptions {
  includeActivity?: boolean;
}

export interface SessionReadReceiptRepository {
  listReadStates(viewerId: string, sessionIds: readonly string[], options?: SessionReadStateOptions): Promise<SessionReadState[]>;
  acknowledge(input: AcknowledgeSessionReadReceiptInput): Promise<SessionReadReceipt>;
  setActivityReview?(input: SetSessionActivityReviewInput): Promise<SessionActivityReview | null>;
}

export class SessionReadReceiptError extends Error {
  constructor(readonly code: "session_not_found" | "stale_terminal_turn", message: string) {
    super(message);
    this.name = "SessionReadReceiptError";
  }
}
