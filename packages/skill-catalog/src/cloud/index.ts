import { z } from "zod";
import { desktop, runtime, setup } from "#cloud-documents";
import { SkillBundle } from "../contract.js";
import { yaml } from "../metadata.js";
import { skillMentions } from "../mentions.js";

const frontmatter = z.object({ name: z.string(), description: z.string() });
const title = (name: string) => name.split("-").map(part => part[0]!.toUpperCase() + part.slice(1)).join(" ");

// Only bundled files enter this registry. A mention cannot provide a path or body.
function plugin(id: string, documents: string[], userInvocable = true) {
  const skills = documents.map(source => {
    const parts = /^---\n([\s\S]*?)\n---\n([\s\S]+)$/.exec(source.replaceAll("\r\n", "\n"));
    if (!parts) throw new Error("Missing Cloud skill metadata");
    return { ...frontmatter.parse(yaml(parts[1]!)), body: parts[2]!.trim() };
  });
  const bundle = SkillBundle.parse({ name: id, skills });
  return bundle.skills!.map(skill => Object.freeze({
    ...skill, source: "Plugin", scope: "app", plugin: bundle.name, pluginTitle: title(bundle.name),
    displayName: title(skill.name), reference: "$" + bundle.name + ":" + skill.name, userInvocable,
  }));
}

export const onboardingSkill = plugin("cloud-environment-onboarding", [setup], false)[0]!;
export const cloudSkills = Object.freeze([...plugin("cloud-environment", [desktop, runtime]), onboardingSkill]);
export const setupPrompt = "Use " + onboardingSkill.reference + " to set up this cloud environment";
export const reviewPrompt = "Use " + onboardingSkill.reference + " to propose setup changes for review";

const invocable = new Map(cloudSkills.filter(skill => skill.userInvocable).map(skill => [skill.reference.slice(1), skill]));
export function cloudSkillContext(prompt: string) {
  const { names } = skillMentions(prompt);
  const selected = [];
  for (const name of names) {
    const skill = invocable.get(name);
    if (skill) selected.push(skill.reference + "\n" + skill.body);
    if (selected.length === 4) break;
  }
  if (selected.length) return ["Selected Cloud skills for this turn. Follow the request and current permissions.", ...selected].join("\n\n");
}
