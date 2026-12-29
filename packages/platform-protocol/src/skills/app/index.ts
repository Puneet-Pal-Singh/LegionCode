import { bundledSkills } from "../bundled.js";
import { documents } from "./catalog.generated.js";

export const appSkills = bundledSkills(documents, false).map(({ name, description, body, metadata, userInvocable, implicit }) => ({
  name, description, body, displayName: metadata?.title,
  scope: "app" as const, source: "App" as const, userInvocable, implicit,
}));
