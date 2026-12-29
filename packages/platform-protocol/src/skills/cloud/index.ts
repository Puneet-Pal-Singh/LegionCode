import { bundledSkills } from "../bundled.js";
import { documents } from "./catalog.generated.js";

const title = (name: string) => name.split("-").map(part => part[0]!.toUpperCase() + part.slice(1)).join(" ");
const plugins = bundledSkills(documents, true);

export const cloudSkills = Object.freeze(plugins.map(({ name, description, body, plugin, metadata }) => {
  if (!plugin) throw new Error("Missing skill namespace");
  return Object.freeze({
    name, description, body, source: "Plugin", scope: "app", plugin, pluginTitle: title(plugin),
    displayName: metadata && "title" in metadata ? metadata.title : title(name),
    reference: "$" + plugin + ":" + name, userInvocable: !(metadata && "workflow" in metadata),
  });
}));

const workflows = cloudSkills.filter(skill => !skill.userInvocable);
if (workflows.length !== 1) throw new Error("Expected one Cloud onboarding workflow");
export const onboardingSkill = workflows[0]!;
const workflow = plugins[cloudSkills.indexOf(onboardingSkill)]!.metadata;
if (!workflow || !("workflow" in workflow)) throw new Error("Missing setup prompts");
export const setupPrompt = workflow.automatic.replace("{skill}", onboardingSkill.reference);
export const reviewPrompt = workflow.review.replace("{skill}", onboardingSkill.reference);
