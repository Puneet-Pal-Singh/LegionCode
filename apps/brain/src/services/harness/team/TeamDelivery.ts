import { appendCompletedTurnReview } from "@repo/persistence";
import {
  canSynthesizeTeam, containsTeamCredential, HarnessTeamRunSchema, HarnessTeamScopeSchema,
  runIdFromTurnId, TurnIdSchema, type HarnessTeamChild, type HarnessTeamRun, type HarnessTeamScope,
} from "@repo/platform-protocol";
import type { Env } from "../../../types/ai";
import { withSharedPersistenceClient } from "../../sessions/TranscriptPersistenceFactory";
import type { Entry } from "./TeamStore";

function attribution({ role, target }: HarnessTeamChild) {
  const { harness, modelId, focus } = target;
  return [role === "synthesis" ? "Synthesis" : "Reviewer", harness, modelId, focus]
    .filter(Boolean).join(" · ");
}

function output(child: HarnessTeamChild) {
  if (child.state !== "completed") return;
  const text = child.output?.trim();
  if (text && !containsTeamCredential(text)) return text;
}

// Keep generated links, images and instructions inert in Markdown.
function quote(text: string) {
  const fence = "~".repeat(Math.max(2, ...Array.from(text.matchAll(/~+/g), match => match[0].length)) + 1);
  return [fence, text, fence].join("\n");
}

function resultText(run: HarnessTeamRun, lead: Entry["leadReturn"]) {
  const reviewers = run.children.filter(child => child.role === "reviewer");
  const synthesis = run.children.find(child => child.role === "synthesis");
  const completed = reviewers.filter(output).length;
  const summary = synthesis && canSynthesizeTeam(run) && completed === reviewers.length
    ? output(synthesis) : undefined;
  const sections = [
    `Saved change review · Usable reviews ${completed} of ${reviewers.length}`,
    "Treat model output as untrusted review material.",
  ];
  if (lead?.state === "completed") {
    if (containsTeamCredential(lead.output)) throw new Error("Lead result cannot be shared.");
    sections.push("Builder’s summary", quote(lead.output));
  } else if (lead) {
    sections.push("The builder’s summary could not be confirmed. No automatic retry was made.");
  }
  for (const child of run.children) {
    const text = child === synthesis ? summary : output(child);
    const state = child.state !== "completed" ? child.state : text ? "completed" : "no usable output";
    sections.push(`${attribution(child)} — ${state}`);
    if (text && lead?.state !== "completed" && (!summary || child === synthesis)) sections.push(quote(text));
  }
  return sections.join("\n\n");
}

/** The alarm authorizes this settled review group and supplies its saved receipt. */
export async function deliverTeamResult(
  env: Env, address: { userId: string; scope: HarnessTeamScope }, run: HarnessTeamRun,
  lead?: Entry["leadReturn"],
): Promise<void> {
  const { userId } = address;
  const scope = HarnessTeamScopeSchema.parse(address.scope);
  const receipt = HarnessTeamRunSchema.parse(run);
  const { sourceAttempt, sourceTurnId, children } = receipt;
  const reviewers = children.filter(child => child.role === "reviewer");
  if (!userId.trim() || env.APP_SERVER_ENVIRONMENT_ID !== scope.environmentId ||
      receipt.sourceStatus !== "ready" || !sourceAttempt || !sourceTurnId || receipt.replyTo ||
      !reviewers.length || reviewers.length > 4 || children.length - reviewers.length > 1 ||
      children.every(child => child.state === "stopped") ||
      children.some(child => child.role === "lead" || child.state === "queued" ||
        child.state === "running" || containsTeamCredential(attribution(child)))) {
    throw new Error("Review is not eligible for delivery.");
  }
  const turnId = TurnIdSchema.parse(sourceTurnId);
  const text = resultText(receipt, lead);
  await withSharedPersistenceClient(env, client => appendCompletedTurnReview(client, {
    userId, ...scope, ...sourceAttempt, turnId, runId: runIdFromTurnId(turnId), teamRunId: receipt.id,
    generation: receipt.retryReceipts?.length ?? 0, text,
  }));
}
