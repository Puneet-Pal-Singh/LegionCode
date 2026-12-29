import { cloudSkills } from "@repo/platform-protocol/cloud-skills";
import { invocableSkills, skillContextLimits, skillMentions } from "@repo/platform-protocol/skills";

const invocable = invocableSkills(cloudSkills, skill => skill.reference.slice(1), skill => skill.userInvocable);

export function cloudSkillContext(prompt: string) {
  const { names } = skillMentions(prompt);
  const selected = new Set<(typeof cloudSkills)[number]>();
  for (const name of names) {
    const skill = invocable.get(name);
    if (skill) selected.add(skill);
    if (selected.size === skillContextLimits.instructions) break;
  }
  if (!selected.size) return;
  const limit = Math.floor(skillContextLimits.characters / selected.size);
  const instructions = Array.from(selected, skill => skill.reference + "\n" +
    (skill.body.length > limit ? skill.body.slice(0, limit) + "\n[truncated]" : skill.body));
  return ["Selected Cloud skills for this turn. Follow the request and current permissions.", ...instructions].join("\n\n");
}
