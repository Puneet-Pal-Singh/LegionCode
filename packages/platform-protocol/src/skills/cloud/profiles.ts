import { z } from "zod";
import { SkillName } from "../contract.js";
import { yaml } from "../metadata.js";

const fields = {
  match: z.string().trim().min(1),
  start: z.string().trim().min(1),
  script: z.string().trim().min(1).refine(text => !text.includes("\0")),
};
const profile = z.discriminatedUnion("kind", [
  z.object({ ...fields, kind: z.literal("install") }).strict(),
  z.object({ ...fields, kind: z.literal("verify"), installers: z.array(SkillName).nonempty() }).strict(),
]);

// Only the bundled onboarding skill supplies profiles. The model can select
// profile IDs and relative directories. It cannot add or modify scripts.
export function setupProfiles(assets: Record<string, string>) {
  const profiles = new Map<string, z.infer<typeof profile>>();
  for (const [file, contents] of Object.entries(assets)) {
    const id = SkillName.parse(file.replace(/\.yaml$/, ""));
    profiles.set(id, profile.parse(yaml(contents)));
  }
  const guidance = [];
  for (const [id, item] of profiles) {
    if (item.kind === "verify" && item.installers.some(key => profiles.get(key)?.kind !== "install"))
      throw new Error("Unknown installer for " + id);
    guidance.push("- " + (item.kind === "verify" ? "Verify " + id + " for " + item.installers.join(", ") : "Install " + id) + " — " + item.match);
  }
  if (!guidance.length) throw new Error("Missing installer profiles");
  return { profiles: profiles as ReadonlyMap<string, z.infer<typeof profile>>, guidance: guidance.join("\n") };
}
