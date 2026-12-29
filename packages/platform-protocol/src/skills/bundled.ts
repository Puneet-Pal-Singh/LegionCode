import { z } from "zod";
import { SkillBundle } from "./contract.js";
import { yaml } from "./metadata.js";

const workflow = z.object({
  workflow: z.literal("environment-setup"),
  automatic: z.string().includes("{skill}"),
  review: z.string().includes("{skill}"),
});
const header = z.object({
  name: z.string(), description: z.string(),
  metadata: z.union([workflow, z.object({ title: z.string().min(1).max(96) }).strict()]).optional(),
});

export function bundledSkills(documents: { path: string; source: string; assets: Record<string, string> }[], plugins: boolean) {
  const seen = new Set<string>();
  return documents.map(({ path, source, assets }) => {
    const parts = /^---\n([\s\S]*?)\n---\n([\s\S]+)$/.exec(source);
    if (!parts) throw new Error("Invalid skill document " + path);
    const { name, description, metadata } = header.parse(yaml(parts[1]!));
    const plugin = plugins ? path.split("/")[0] : undefined;
    if (path !== (plugin ? plugin + "/skills/" : "") + name || seen.has(path)) throw new Error("Invalid skill path " + path);
    seen.add(path);
    const bundle = SkillBundle.parse({ name: plugin ?? name, skills: [{ name, description, body: parts[2]!.trim() }] });
    return { ...bundle.skills![0]!, plugin, metadata, assets };
  });
}
