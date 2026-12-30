import { reviewPrompt, setupPrompt } from "@repo/platform-protocol/cloud-skills";
export { cloudSkills, onboardingSkill, setupPrompt, reviewPrompt } from "@repo/platform-protocol/cloud-skills";

// Retain recognition of saved setup conversations from before skill attachments.
export function isSetupPrompt(input: string) {
  return input === setupPrompt || input === reviewPrompt || input.startsWith("Cloud environment setup · ");
}

export { resolveSetupPlan, setupOutput } from "./setup-plan.js";

import type { AppServerClient } from "./app-server-client.js";
import type { PersonalSkillEntry } from "@repo/platform-protocol/skills";
export { personalReference, loadPersonalSkills, personalInstructions, personalNames, parseSkillDocument, skillDocument, type PersonalSkillEntry } from "@repo/platform-protocol/skills";

export async function listPersonalSkills(client: AppServerClient, signal?: AbortSignal) {
  const entries: PersonalSkillEntry[] = [];
  let after: string | undefined;
  do {
    signal?.throwIfAborted();
    const page = await client.personalSkills({ action: "list", after });
    entries.push(...page.entries);
    if (page.after && after && page.after <= after) throw new Error("Invalid skill page");
    after = page.after;
  } while (after);
  return entries;
}
