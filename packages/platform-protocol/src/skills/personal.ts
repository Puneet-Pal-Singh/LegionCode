import { z } from "zod";
import { SkillName } from "./contract.js";
import { yaml } from "./metadata.js";
import { skillContextLimits, skillMentions } from "./mentions.js";

export const skillHeader = z.object({
  agent: z.enum(["plan", "build"]).optional(),
  "argument-hint": z.string().optional(),
  name: SkillName.optional(),
  description: z.string().trim().min(1).max(1024).optional(),
  "user-invocable": z.boolean().optional(),
  "disable-model-invocation": z.boolean().optional(),
});

// Leave room for the envelope within the standard hosted request budget.
export const skillDocument = z.string().min(1).max(skillContextLimits.characters)
  .refine(text => !text.includes("\0") && new TextEncoder().encode(JSON.stringify(text)).length <= 24 * 1024);

export function parseSkillDocument(text: string) {
  const match = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*\n([\s\S]+)$/.exec(text.replace(/^\uFEFF/, "").replaceAll("\r\n", "\n"));
  if (!match) throw new Error("Expected SKILL.md front matter and instructions.");
  const data = skillHeader.parse(yaml(match[1]!));
  const body = match[2]!.trim();
  if (!data.name || !data.description || !body || body.includes("\0") || data["user-invocable"] === false)
    throw new Error("Expected an invocable skill with a name, description and instructions.");
  return { name: data.name, description: data.description, agent: data.agent, argumentHint: data["argument-hint"], body };
}

const revision = z.string().uuid();
const listing = z.object({ name: SkillName, description: z.string().max(1024), revision }).strict();
export const PersonalSkillRequest = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list"), after: SkillName.optional() }).strict(),
  z.object({ action: z.literal("read"), name: SkillName }).strict(),
  z.object({ action: z.literal("save"), name: SkillName, text: skillDocument, revision: revision.nullable() }).strict(),
  z.object({ action: z.literal("delete"), name: SkillName, revision }).strict(),
]);
export const PersonalSkillResult = z.object({
  entries: z.array(listing).max(100), after: SkillName.optional(), text: skillDocument.optional(),
}).strict();
export type PersonalSkillRequest = z.infer<typeof PersonalSkillRequest>;
export type PersonalSkillResult = z.infer<typeof PersonalSkillResult>;
export type PersonalSkillEntry = PersonalSkillResult["entries"][number];

// Qualify personal references so a project or installed plugin cannot silently
// replace a saved instruction. Never send the prompt itself to the library.
export const personalReference = (name: string) => "$personal:" + name;
export function personalNames(prompt: string) {
  const names = [];
  for (const key of skillMentions(prompt).names) {
    const [scope, name] = key.split(":");
    if (scope !== "personal") continue;
    names.push(SkillName.parse(name));
    if (names.length > skillContextLimits.instructions) throw new Error("Too many skills selected.");
  }
  return names;
}

export async function loadPersonalSkills(prompt: string, read: (name: string) => Promise<PersonalSkillResult>) {
  return Promise.all(personalNames(prompt).map(async name => {
    const { text } = await read(name);
    if (!text || parseSkillDocument(text).name !== name)
      throw new Error(personalReference(name) + " is unavailable. Refresh your skills.");
    return text;
  }));
}

export function personalInstructions(prompt: string, documents: string[], mode?: string) {
  const names = personalNames(prompt);
  if (names.length !== documents.length) throw new Error("Missing personal skill selection.");
  const parts = documents.map((text, i) => {
    const { name, body, agent } = parseSkillDocument(text);
    if (names[i] !== name || (agent && agent !== mode))
      throw new Error("Skill unavailable for this request or mode.");
    return personalReference(name) + "\n" + body;
  });
  const context = parts.join("\n\n");
  if (context.length > skillContextLimits.characters) throw new Error("Selected instructions exceed the skill context limit.");
  return context && "User-selected personal skills for this request. Respect existing permissions and instructions.\n\n" + context;
}
