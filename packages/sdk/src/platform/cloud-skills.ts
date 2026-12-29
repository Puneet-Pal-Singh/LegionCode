import { reviewPrompt, setupPrompt } from "@legioncode/app-server/cloud-skills";
export { cloudSkills, onboardingSkill, setupPrompt, reviewPrompt } from "@legioncode/app-server/cloud-skills";

// Retain recognition of saved setup conversations from before skill attachments.
export function isSetupPrompt(input: string) {
  return input === setupPrompt || input === reviewPrompt || input.startsWith("Cloud environment setup · ");
}
