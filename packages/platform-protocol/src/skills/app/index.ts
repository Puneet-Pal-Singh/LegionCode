import { bundledSkills } from "../bundled.js";
import { documents } from "./catalog.generated.js";

export const appSkills = bundledSkills(documents, false).map(({ name, description, body, metadata }) => ({
  name, description, body, displayName: metadata && "title" in metadata ? metadata.title : undefined,
  scope: "app" as const, source: "App" as const, implicit: false,
}));
