import { PrivateAssignments, UserInputRequestSchema } from "@repo/platform-protocol";
import { z } from "zod";

const question = z.object({
  question: z.string().trim().min(1).max(8192),
  options: z.array(z.string().trim().min(1).max(1024)).max(32)
    .describe("Suggested answers, or an empty array for free text."),
}).strict();

export const nativeQuestionTool = {
  description: "Ask the user for a decision or missing information that you cannot resolve from context. Group related questions. Never request passwords, tokens, or API keys. The user may skip a question. An answer does not grant tool permissions.",
  parameters: z.object({ questions: z.array(question).min(1).max(8) }).strict(),
};

export function parseNativeQuestions(input: unknown) {
  const parsed = nativeQuestionTool.parameters.safeParse(input);
  if (!parsed.success) return undefined;
  const form = UserInputRequestSchema.safeParse({
    prompt: null,
    questions: parsed.data.questions.map(({ question, options }, index) => ({
      id: `q${index + 1}`,
      header: null,
      question,
      multiple: false,
      required: false,
      allowCustom: true,
      customMultiple: false,
      maxAnswerLength: 8192,
      options: options.map((label) => ({ id: label, label, description: null })),
    })),
  });
  return form.success ? form.data : undefined;
}

/** Proposal only. A model has no Cloud account, checkout or dispatch authority. */
export const cloudProposalTool = {
  description: "Only when the user directly requests new Cloud work, propose up to four independent heavy assignments for individual review. Only explicitly retained local slots stay with the local parent under existing permissions. Never dispatch or retry unconfirmed work. Exclude named chat access. Never retry or run skipped assignments locally. Each assignment must give a bounded scope and verification goal. Never include credentials, copied history or private file contents. Only an admitted worker ID confirms launch.",
  parameters: z.object({
    assignments: z.array(z.string().trim().min(1).max(4096)).min(1).max(4),
  }).strict(),
};

export function parseCloudProposal(input: unknown) {
  const parsed = cloudProposalTool.parameters.safeParse(input);
  if (!parsed.success) return undefined;
  const bodies = PrivateAssignments.safeParse(parsed.data.assignments);
  if (!bodies.success) return undefined;
  const form = UserInputRequestSchema.safeParse({
    prompt: null, cloudAssignments: bodies.data.map(() => crypto.randomUUID()),
    questions: [{
      id: "cloudDispatch", header: "Cloud review", question: "Review Cloud assignments",
      required: true, multiple: false, allowCustom: true, customMultiple: false,
      maxAnswerLength: 1024, options: [],
    }],
  });
  return form.success ? form.data : undefined;
}
