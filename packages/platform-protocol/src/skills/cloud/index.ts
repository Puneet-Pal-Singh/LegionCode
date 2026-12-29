import { setupProfiles } from "./profiles.js";
import { bundledSkills } from "../bundled.js";
import { documents } from "./catalog.generated.js";

const title = (name: string) => name.split("-").map(part => part[0]!.toUpperCase() + part.slice(1)).join(" ");
const plugins = bundledSkills(documents, true);

const workflows = plugins.filter(skill => skill.metadata && "workflow" in skill.metadata);
if (workflows.length !== 1) throw new Error("Expected one Cloud onboarding workflow");
const { metadata: workflow, assets } = workflows[0]!;
if (!workflow || !("workflow" in workflow)) throw new Error("Missing setup prompts");
const { profiles, guidance } = setupProfiles(assets);
export { profiles as onboardingProfiles };

export const cloudSkills = Object.freeze(plugins.map(({ name, description, body, plugin, metadata }) => {
  if (!plugin) throw new Error("Missing skill namespace");
  return Object.freeze({
    name, description, body: metadata === workflow ? body.replace("{{profiles}}", guidance) : body, source: "Plugin", scope: "app", plugin, pluginTitle: title(plugin),
    displayName: metadata && "title" in metadata ? metadata.title : title(name),
    reference: "$" + plugin + ":" + name, userInvocable: !(metadata && "workflow" in metadata),
  });
}));

export const onboardingSkill = cloudSkills.find(skill => !skill.userInvocable)!;
export const setupPrompt = workflow.automatic.replace("{skill}", onboardingSkill.reference);
export const reviewPrompt = workflow.review.replace("{skill}", onboardingSkill.reference);
