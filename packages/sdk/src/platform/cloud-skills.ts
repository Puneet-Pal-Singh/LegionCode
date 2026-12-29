import { reviewPrompt, setupPrompt } from "@repo/platform-protocol/cloud-skills";
export { cloudSkills, onboardingSkill, setupPrompt, reviewPrompt } from "@repo/platform-protocol/cloud-skills";

// Retain recognition of saved setup conversations from before skill attachments.
export function isSetupPrompt(input: string) {
  return input === setupPrompt || input === reviewPrompt || input.startsWith("Cloud environment setup · ");
}

export { resolveSetupPlan, setupOutput } from "./setup-plan.js";
