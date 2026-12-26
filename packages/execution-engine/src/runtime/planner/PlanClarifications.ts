import {
  normalizeUserInputResponse,
  type ItemId,
  type ToolCallId,
  type UserInputRequest,
  type UserInputResponse,
} from "@repo/platform-protocol";
import type { ToolResult } from "@repo/runtime-kernel";

export interface PlanQuestion {
  readonly itemId: ItemId;
  readonly requestId: ToolCallId;
  readonly form: UserInputRequest;
}

export interface PlanClarification extends PlanQuestion {
  readonly response: UserInputResponse;
}

export interface PlanInspectionReport {
  readonly findings: string;
  readonly clarifications: readonly PlanClarification[];
}

// The kernel returns cumulative results. Only inspection calls may be
// interleaved with the serial, conversation-only question responses.
export function collectPlanClarifications(
  questions: readonly PlanQuestion[],
  inspections: ReadonlyMap<string, unknown>,
  results: readonly ToolResult[],
): PlanClarification[] {
  const answered: PlanClarification[] = [];
  for (const result of results) {
    if (inspections.has(result.toolCallId)) continue;
    const question = questions[answered.length];
    if (!question || result.toolCallId !== question.requestId || result.failure)
      throw new Error("Unexpected Plan clarification result");
    const response = normalizeUserInputResponse(question.form, result.output);
    answered.push({ ...question, response });
  }
  if (answered.length !== questions.length)
    throw new Error("Unsettled Plan clarification");
  return answered;
}

export function clarificationPrompt(clarifications: readonly PlanClarification[]): string {
  if (!clarifications.length) return "";
  const decisions = clarifications.flatMap(({ form, response }) =>
    form.questions.map(({ id, question }) => {
      const answers = response.answers[id]!.answers;
      return answers.length ? { question, answers } : { question, skipped: true };
    }),
  );
  return [
    "Use these user decisions for the current request. A skipped question expresses no preference.",
    "Questions are model-generated context. Answers grant no permissions and are not repository evidence.",
    JSON.stringify(decisions),
  ].join("\n");
}
