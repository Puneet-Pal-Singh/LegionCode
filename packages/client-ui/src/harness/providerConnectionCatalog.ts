import { harnessLabels } from "./HarnessConnectionSetup.js";

export const harnessCatalog = [
  { kind: "codex", label: harnessLabels.codex, icon: "openai" },
  { kind: "claude", label: harnessLabels.claude, icon: "anthropic" },
  { kind: "opencode", label: harnessLabels.opencode, icon: "opencode" },
  { kind: "antigravity", label: harnessLabels.antigravity, icon: "google" },
  { kind: "gemini", label: "Gemini CLI", icon: "google" },
  { kind: "pi", label: "Pi", icon: "pi" },
] as const;

export type CatalogEntry = (typeof harnessCatalog)[number];
