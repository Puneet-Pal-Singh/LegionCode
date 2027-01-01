import { AssignmentReferences } from "./cloud-review.js";
import { z } from "zod";
import { TurnIdSchema, UserIdSchema } from "./ids.js";

const QuestionIdSchema = z.string().min(1).max(160).refine(
  (value) => value.trim().length > 0 && !["__proto__", "prototype", "constructor"].includes(value),
  "Invalid question identity",
);
const OptionIdSchema = z.string().min(1).max(1024);
const QuestionOptionSchema = z.object({
  id: OptionIdSchema,
  label: z.string().min(1).max(1024),
  description: z.string().max(4096).nullable(),
}).strict();

/** Public, provider-independent form. Native mappers retain stricter constraints. */
export const UserInputQuestionSchema = z.object({
  id: QuestionIdSchema,
  header: z.string().max(240).nullable(),
  question: z.string().min(1).max(8192),
  multiple: z.boolean(),
  required: z.boolean(),
  allowCustom: z.boolean(),
  /** Some native forms permit one free-text answer alongside multi-select options. */
  customMultiple: z.boolean(),
  maxAnswerLength: z.number().int().min(1).max(8192),
  options: z.array(QuestionOptionSchema).max(32),
}).strict().superRefine((question, context) => {
  if (new Set(question.options.map((option) => option.id)).size !== question.options.length)
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["options"], message: "Question options must have distinct identities" });
  if (!question.allowCustom && question.options.length === 0)
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["options"], message: "Question has no supported answer" });
});
export type UserInputQuestion = z.infer<typeof UserInputQuestionSchema>;

const byteLength = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
export const UserInputRequestSchema = z.object({
  chatExchange: z.object({
    action: z.enum(["read_chat", "send_message_to_chat", "wait_for_chat", "start_child_chats"]),
    target: z.string().trim().min(1).max(160),
    launchedPair: z.literal(true).optional(),
    // Only the live provider form carries a body. NativeUserInput replaces
    // it with a fresh reference before requesting a lifecycle question.
    privateRef: z.string().uuid().optional(),
    message: z.string().trim().min(1).max(2000).optional(),
  }).strict().optional(),
  cloudAssignments: AssignmentReferences.optional(),
  prompt: z.string().max(8192).nullable(),
  questions: z.array(UserInputQuestionSchema).min(1).max(8),
}).strict().superRefine((request, context) => {
  if (request.chatExchange) {
    const { action, target, launchedPair, message, privateRef } = request.chatExchange;
    const field = request.questions[0];
    const paired = action === "start_child_chats" || launchedPair;
    const label = {
      read_chat: "Read chat · " + target,
      wait_for_chat: launchedPair ? "Wait for chats" : "Wait for chat · " + target,
      send_message_to_chat: "Send message to chat · " + target,
      start_child_chats: "Start chats",
    }[action];
    const validBody = action === "send_message_to_chat"
      ? (message !== undefined) !== (privateRef !== undefined)
      : message === undefined && (privateRef === undefined || action === "start_child_chats");
    if (!validBody || request.cloudAssignments || request.prompt !== null || request.questions.length !== 1 ||
        field?.id !== "chatExchange" || field.header !== null || field.question !== label ||
        !field.required || field.multiple || !field.allowCustom || field.customMultiple ||
        field.maxAnswerLength !== 8192 || field.options.length || (paired && target !== "local and Cloud chats") ||
        (launchedPair && action !== "wait_for_chat"))
      context.addIssue({ code: z.ZodIssueCode.custom, message: "Invalid chat exchange" });
  }
  const review = request.questions[0];
  if (request.cloudAssignments && (request.prompt !== null || request.questions.length !== 1 ||
      review?.id !== "cloudDispatch" || review.header !== "Cloud review" || review.question !== "Review Cloud assignments" ||
      !review.required || review.multiple || !review.allowCustom || review.customMultiple || review.options.length))
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Invalid Cloud review form" });
  if (new Set(request.questions.map((question) => question.id)).size !== request.questions.length)
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["questions"], message: "Questions must have distinct identities" });
  if (byteLength(request) > 65_536)
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Question form exceeds its byte bound" });
});
export type UserInputRequest = z.infer<typeof UserInputRequestSchema>;

/** The native provider can supply a message, but the lifecycle can only carry its reference. */
export const PublicUserInputRequestSchema = UserInputRequestSchema.refine(({ chatExchange: chat }) =>
  !chat || (chat.message === undefined &&
    ((chat.action === "send_message_to_chat" || chat.action === "start_child_chats") === !!chat.privateRef)),
"Invalid public chat request");

export const UserInputResponseSchema = z.object({
  answers: z.record(QuestionIdSchema, z.object({
    answers: z.array(z.string().max(8192)).max(32),
  }).strict()),
}).strict().superRefine((response, context) => {
  if (Object.keys(response.answers).length > 8 || byteLength(response) > 65_536)
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Question response exceeds its bound" });
});
export type UserInputResponse = z.infer<typeof UserInputResponseSchema>;

/** Pure validation/normalization, before reservations, claims, append or effects.
 * Preserve exact option IDs/free text and deterministic descriptor order.
 */
export function normalizeUserInputResponse(requestInput: unknown, responseInput: unknown): UserInputResponse {
  const request = UserInputRequestSchema.parse(requestInput);
  const response = UserInputResponseSchema.parse(responseInput);
  const questions = new Map(request.questions.map((question) => [question.id, question]));
  for (const id of Object.keys(response.answers)) {
    if (!questions.has(id)) throw new Error("Question response has an unknown identity");
  }
  const answers: UserInputResponse["answers"] = Object.create(null);
  for (const question of request.questions) {
    const values = response.answers[question.id]?.answers ?? [];
    if ((question.required && (values.length === 0 || values.some((value) => value.length === 0))) ||
        (!question.multiple && values.length > 1) ||
        new Set(values).size !== values.length ||
        values.some((value) => value.length > question.maxAnswerLength))
      throw new Error("Question response violates its answer constraints");
    const offered = new Set(question.options.map((option) => option.id));
    const hasCustom = values.some((value) => !offered.has(value));
    if ((!question.allowCustom && hasCustom) ||
        values.some((value) => !offered.has(value) && !value.trim()) ||
        (hasCustom && !question.customMultiple && values.length > 1))
      throw new Error("Question response contains an unavailable option");
    answers[question.id] = { answers: [...values] };
  }
  return UserInputResponseSchema.parse({ answers });
}

/** Exact durable request identity; the authenticated host supplies its actor. */
export const SubmitUserInputResponseRequestSchema = z.object({
  turnId: TurnIdSchema,
  requestId: z.string().min(1).max(160),
  respondedBy: UserIdSchema.nullable(),
  claimToken: z.string().uuid().optional(),
  response: UserInputResponseSchema,
}).strict();
export type SubmitUserInputResponseRequest = z.infer<typeof SubmitUserInputResponseRequestSchema>;

// Dispatch only user-written assignments, never a model-generated payload.
// Separate lines make the exact text crossing the Cloud boundary explicit.
export function childChatRequest(prompt: string) {
  const lines = prompt.trim().split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
  const [intent, localLine, cloudLine, parent] = lines;
  if ((lines.length !== 3 && lines.length !== 4) || !intent || !localLine || !cloudLine ||
      !/^(?:please )?(?:start|launch|spawn) (?:one|1) local (?:child )?(?:chat|agent) and (?:one|1) cloud (?:child )?(?:chat|agent)[.!]?$/iu.test(intent) ||
      (parent && !/^parent:\s+\S/iu.test(parent))) return;
  const assignment = /^local( \[explore\])?:\s+(.{1,4096})$/iu.exec(localLine);
  const local = assignment?.[2];
  const localRole = assignment?.[1] ? "explore" as const : undefined;
  const remote = /^cloud( \[explore\])?:\s+(.{1,4096})$/iu.exec(cloudLine);
  const draft = /^cloud \[pr\]:\s+([^|]{1,256})\s+\|\s+(.{1,4096})$/iu.exec(cloudLine);
  const draftTitle = draft?.[1]?.trim();
  const cloud = remote?.[2] ?? draft?.[2];
  const cloudRole = remote?.[1] ? "explore" as const : undefined;
  if (local && cloud && !/-----BEGIN [A-Z ]*PRIVATE KEY|\b(?:password|api[_-]?key|token|secret|authorization)\s*[:=]/iu.test(prompt)) {
    const launchOnly = !parent || /^parent:\s+(?:launch only|report launches only|stop after launch|do not wait)[.!]?$/iu.test(parent);
    if (draft && (!draftTitle || launchOnly)) return;
    return { local, localRole, cloud, cloudRole, draftTitle, launchOnly, parent: launchOnly ? undefined : parent?.slice(7).trim() };
  }
}

export function chatLaunchForm(action: "start_child_chats" | "wait_for_chat") {
  return UserInputRequestSchema.parse({
    prompt: null, chatExchange: { action, target: "local and Cloud chats", ...(action === "wait_for_chat" && { launchedPair: true }) },
    questions: [{ id: "chatExchange", header: null, question: action === "wait_for_chat" ? "Wait for chats" : "Start chats",
      required: true, multiple: false, allowCustom: true, customMultiple: false, maxAnswerLength: 8192, options: [] }],
  });
}

// A receipt can be persisted and replayed. Only display known statuses,
// never a server error body or the CLI's stderr.
export const chatLaunchIssues = [
  "Local launch unconfirmed.", "Cloud project lookup failed.", "Cloud checkout unavailable.",
  "Cloud destination unavailable.", "Cloud launch context changed.", "Cloud session unconfirmed.",
  "Check GitHub access in Settings → Git & worktrees → Choose repository.",
  "GitHub is temporarily unavailable. Try again later.",
  "Cloud model unavailable.", "Cloud reservation unconfirmed.", "Cloud delivery unconfirmed.",
] as const;
