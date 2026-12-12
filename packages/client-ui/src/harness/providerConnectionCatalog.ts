import { harnessLabels } from "./HarnessConnectionSetup.js";

export const harnessCatalog = [
  { kind: "codex", label: harnessLabels.codex, icon: "codex" },
  { kind: "claude", label: harnessLabels.claude, icon: "claude" },
  { kind: "opencode", label: harnessLabels.opencode, icon: "opencode" },
  { kind: "antigravity", label: harnessLabels.antigravity, icon: "antigravity" },
  { kind: "gemini", label: "Gemini CLI", icon: "gemini" },
  { kind: "pi", label: "Pi", icon: "pi" },
] as const;

export type CatalogEntry = (typeof harnessCatalog)[number];
