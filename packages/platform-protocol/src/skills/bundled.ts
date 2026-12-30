import { z } from "zod";
import { SkillBundle } from "./contract.js";
import { yaml } from "./metadata.js";

const presentation = z.object({
  title: z.string().trim().min(1).max(96).optional(),
  usage: z.string().trim().min(1).max(512).optional(),
});
const workflow = presentation.extend({
  workflow: z.literal("environment-setup"),
  automatic: z.string().includes("{skill}"),
  review: z.string().includes("{skill}"),
});
const header = z.object({
  name: z.string(), description: z.string(),
  "user-invocable": z.boolean().optional(),
  "disable-model-invocation": z.boolean().optional(),
  metadata: z.union([workflow, presentation.extend({ workflow: z.never().optional() })]).optional(),
});

export function bundledSkills(documents: { path: string; source: string; assets: Record<string, string> }[], plugins: boolean) {
  const seen = new Set<string>();
  return documents.map(({ path, source, assets }) => {
    const parts = /^---\n([\s\S]*?)\n---\n([\s\S]+)$/.exec(source);
    if (!parts) throw new Error("Invalid skill document " + path);
    const data = header.parse(yaml(parts[1]!));
    const { name, description, metadata } = data;
    const plugin = plugins ? path.split("/")[0] : undefined;
    if (path !== (plugin ? plugin + "/skills/" : "") + name || seen.has(path)) throw new Error("Invalid skill path " + path);
    seen.add(path);
    const bundle = SkillBundle.parse({ name: plugin ?? name, skills: [{ name, description, body: parts[2]!.trim() }] });
    return {
      ...bundle.skills![0]!, plugin, metadata, assets,
      userInvocable: data["user-invocable"] !== false && !metadata?.workflow,
      implicit: data["disable-model-invocation"] === false,
    };
  });
}
