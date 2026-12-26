import { PlannerError } from "../planner/index.js";
import { LLMTimeoutError } from "../llm/index.js";

const STRUCTURED_SCHEMA_MISMATCH_SENTINEL =
  "No object generated: response did not match schema";

export function buildPlanningRecoveryMessage(error: unknown): string | null {
  if (isPlanningSchemaMismatchError(error)) {
    return "The model could not produce a valid proposal. Retry with a narrower goal or another model.";
  }

  if (isPlanningTimeoutError(error)) {
    return "Planning timed out before the proposal was ready. Retry with a narrower goal.";
  }

  return null;
}

function isPlanningSchemaMismatchError(error: unknown): boolean {
  if (error instanceof PlannerError && error.code === "PLAN_SCHEMA_MISMATCH") {
    return true;
  }
  if (!(error instanceof Error)) {
    return false;
  }
  return error.message.includes(STRUCTURED_SCHEMA_MISMATCH_SENTINEL);
}

function isPlanningTimeoutError(error: unknown): boolean {
  if (error instanceof LLMTimeoutError) {
    return error.phase === "planning";
  }
  if (error instanceof PlannerError && error.code === "PLAN_GENERATION_TIMEOUT") {
    return true;
  }
  if (!(error instanceof Error)) {
    return false;
  }

  return (
    error.name === "LLMTimeoutError" &&
    error.message.includes("(phase=planning)")
  );
}
