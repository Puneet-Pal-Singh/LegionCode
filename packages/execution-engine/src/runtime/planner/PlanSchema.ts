import { PlanProposalSchema } from "./PlanProposal.js";

/** Only descriptive proposals are valid provider output, including in review mode. */
export const PlanSchema = PlanProposalSchema;
export type { PlanProposal as Plan } from "./PlanProposal.js";

export function validatePlan(value: unknown) {
  return PlanSchema.parse(value);
}

export function safeValidatePlan(value: unknown) {
  return PlanSchema.safeParse(value);
}
