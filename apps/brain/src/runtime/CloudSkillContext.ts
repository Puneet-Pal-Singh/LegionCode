import { cloudSkills } from "@repo/platform-protocol/cloud-skills";
import { skillMentions } from "@repo/platform-protocol/skills";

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
