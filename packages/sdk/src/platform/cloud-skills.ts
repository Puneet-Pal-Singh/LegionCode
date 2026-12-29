import { reviewPrompt, setupPrompt } from "@repo/skill-catalog/cloud";
export { cloudSkills, onboardingSkill, setupPrompt, reviewPrompt } from "@repo/skill-catalog/cloud";

// Retain recognition of saved setup conversations from before skill attachments.
export function isSetupPrompt(input: string) {
  return input === setupPrompt || input === reviewPrompt || input.startsWith("Cloud environment setup · ");
}
