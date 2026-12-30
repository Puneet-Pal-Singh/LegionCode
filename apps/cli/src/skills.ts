import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { basename } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { listPersonalSkills, loadPersonalSkills, personalInstructions, personalNames, personalReference, parseSkillDocument, skillDocument } from "@legioncode/sdk/cloud-skills";
import { account } from "./account.js";
import { CloudCliError } from "./errors.js";

export async function localPrompt(prompt: string, write: boolean) {
  if (!personalNames(prompt).length) return prompt;
  const { client } = await account();
  const docs = await loadPersonalSkills(prompt, name => client.personalSkills({ action: "read", name }));
  return prompt + "\n\n" + personalInstructions(prompt, docs, write ? "build" : "plan");
}

async function importFile(path: string) {
  if (basename(path) !== "SKILL.md") throw new CloudCliError("Choose a SKILL.md file.");
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 24576) throw new Error();
    const text = skillDocument.parse(await file.readFile("utf8"));
    return { text, name: parseSkillDocument(text).name };
  } catch {
    throw new CloudCliError("Expected SKILL.md with name, description and instructions within 24 KiB.");
  } finally { await file.close(); }
}

export async function manageSkills([action, value, ...extra]: string[], json: boolean) {
  const display = (data: unknown, text: string) => console.log(json ? JSON.stringify(data) : stripVTControlCharacters(text));
  if (extra.length || !(action === "list" ? !value : value && action && ["show", "add", "update", "remove"].includes(action)))
    throw new CloudCliError("See legioncode --help for skill commands.");
  const file = value && (action === "add" || action === "update") ? await importFile(value) : undefined;
  const { client } = await account();
  if (action === "list") {
    const entries = await listPersonalSkills(client);
    return display(entries, entries.map(e => personalReference(e.name) + "  " + e.description).join("\n"));
  }
  const name = file?.name ?? value!;
  const current = action === "add" ? undefined : await client.personalSkills({ action: "read", name });
  const revision = current?.entries[0]?.revision;
  if (action !== "add" && !revision) throw new CloudCliError("Skill unavailable.");
  if (action === "show") return display(current, current!.text!);
  if (file) await client.personalSkills({ action: "save", ...file, revision: revision ?? null });
  else await client.personalSkills({ action: "delete", name, revision: revision! });
  display({ action, name }, personalReference(name));
}
