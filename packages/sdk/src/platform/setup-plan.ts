import { z } from "zod";
import { CloudEnvironmentDefinitionSchema, type CloudEnvironmentDefinition } from "@repo/platform-protocol";
import { onboardingProfiles } from "@repo/platform-protocol/cloud-skills";

const directory = z.string().max(240).refine(path =>
  path === "." || path.split("/").every(part => /^[a-zA-Z0-9_][\w.-]*$/.test(part)));
const choice = z.object({ id: z.string(), verify: z.string(), directory }).strict();
const selection = z.object({
  cloudEnvironment: z.string(),
  installers: z.array(z.union([choice, choice.pick({ id: true })])).nonempty(),
}).strict();

// Parse a single terminal object. A proposal containing shell text cannot be
// accepted by the automatic path, even alongside an otherwise valid selection.
export function setupOutput(content: string) {
  const tail = content.trimEnd();
  const offset = tail.lastIndexOf("```json");
  if (offset < 0 || offset !== tail.indexOf("```json") || tail.length - offset > 24000 || !tail.endsWith("```")) return;
  try {
    const value: unknown = JSON.parse(tail.slice(offset + 7, -3));
    return { value, inspection: tail.slice(0, offset).trim() };
  } catch {
    return;
  }
}

export function resolveSetupPlan(content: string, draft: CloudEnvironmentDefinition) {
  const output = setupOutput(content);
  if (!output) return;
  const result = selection.safeParse(output.value);
  if (!result.success || result.data.cloudEnvironment !== draft.name ||
      result.data.installers.length !== draft.repositories.length) return;
  const functions = new Map<string, string>();
  const commands = [];
  const startup = [];
  for (const [index, item] of result.data.installers.entries()) {
    const install = onboardingProfiles.get(item.id);
    if (install?.kind !== "install") return;
    const repo = draft.repositories[index]!;
    const root = index ? "cloud-repos/" + repo.owner + "/" + repo.name : ".";
    const name = "install_" + item.id.replaceAll("-", "_");
    functions.set(name, [name + "() {", install.script, "}"].join("\n"));
    const block = ["(", "cd '" + root + "'", name];
    const start = [root + " · " + item.id, install.start];
    if ("verify" in item) {
      const check = onboardingProfiles.get(item.verify);
      if (check?.kind !== "verify" || !check.installers.includes(item.id)) return;
      const path = item.directory === "." ? "" : "/" + item.directory;
      block.push('check=$(mktemp -d)', 'cp -a . "$check/project"',
        'cd -P "$check/project' + path + '"',
        'test "$PWD" = "$(cd -P "$check/project" && pwd)' + path + '"',
        check.script.replaceAll("{{installer}}", item.id));
      start.push("Verified directory " + item.directory + ". " + check.start);
    }
    commands.push([...block, ")"].join("\n"));
    startup.push(start.join("\n"));
  }
  const parsed = CloudEnvironmentDefinitionSchema.safeParse({
    ...draft,
    installScript: ["set -eo pipefail", ...functions.values(), ...commands].join("\n"),
    startInstructions: startup.join("\n\n"),
  });
  if (parsed.success) return { draft: parsed.data, inspection: output.inspection };
}
