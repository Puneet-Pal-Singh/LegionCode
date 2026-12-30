import type { z } from "zod";
import type { LocalPersistence } from "@repo/event-store/local";
import { localSkillLimits, SkillBundle, type SkillSummary } from "./contract.js";
import { commandName } from "./commands.js";
import { parseSkillDocument } from "@repo/platform-protocol/skills";
import { redactHome } from "./discovery.js";

type Bundle = z.infer<typeof SkillBundle>;
type Store = LocalPersistence["skillPackages"];
type Definition = Omit<SkillSummary, "enabled"> & { body: string };

export function inspectPackage(text: string) {
  if (!/^\uFEFF?---/.test(text)) return SkillBundle.parse(JSON.parse(text));
  const skill = parseSkillDocument(text);
  return SkillBundle.parse({ name: skill.name, skills: [skill] });
}

function definitions(bundle: Bundle): Definition[] {
  const source = { scope: "project", source: "Plugin", plugin: bundle.name } as const;
  return [
    ...bundle.skills?.map(skill => ({ ...source, ...skill, name: bundle.name + ":" + skill.name, implicit: skill.implicit === true })) ?? [],
    ...bundle.commands?.map(command => ({
      ...source, ...command, name: commandName(command.name), implicit: false,
    })) ?? [],
  ].map(item => ({
    ...item, description: redactHome(item.description), body: redactHome(item.body),
    argumentHint: item.argumentHint && redactHome(item.argumentHint),
  }));
}

export function installedPackages(records: ReturnType<Store>) {
  const entries = new Map<string, Definition>();
  const installed = records.map(({ id, content }) => {
    const items = definitions(SkillBundle.parse(JSON.parse(content)));
    for (const item of items) {
      if (entries.has(item.name)) throw new Error("Duplicate installed skill");
      entries.set(item.name, item);
    }
    return { id, names: items.map(item => item.name) };
  });
  return { entries, installed };
}

export function checkPackage(bundle: Bundle, existing: SkillSummary[], packages: ReturnType<typeof installedPackages>["installed"]) {
  const items = definitions(bundle);
  const used = new Set([...existing.map(skill => skill.name), ...packages.flatMap(item => item.names)]);
  if (!items.length || packages.some(item => item.id === bundle.name) ||
      packages.flatMap(item => item.names).length + items.length > localSkillLimits.installed) throw new Error("Package unavailable");
  for (const item of items) {
    if (used.has(item.name) || Buffer.byteLength(item.body) > 65536) throw new Error("Invalid or duplicate entry");
    used.add(item.name);
  }
}
