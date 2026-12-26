import { UserInputRequestSchema } from "@repo/platform-protocol";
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
