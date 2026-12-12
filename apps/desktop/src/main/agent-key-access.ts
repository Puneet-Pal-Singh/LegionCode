import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { z } from "zod";
import { AgentProvider, agentProviders, type CatalogKind } from "../shared/local-provider-profile";
import { RuntimeCredentialReferenceSchema } from "./runtime-credentials";

export const AgentGrant = z.object({
  identity: z.string(),
  references: z.array(RuntimeCredentialReferenceSchema).min(1).max(AgentProvider.options.length),
}).strict();
export type AgentGrant = z.infer<typeof AgentGrant>;

const keyNames: Record<AgentProvider, string> = {
  openai: "OPENAI_API_KEY", anthropic: "ANTHROPIC_API_KEY", google: "GEMINI_API_KEY",
  openrouter: "OPENROUTER_API_KEY", groq: "GROQ_API_KEY", mistral: "MISTRAL_API_KEY",
  together: "TOGETHER_AI_API_KEY", cohere: "COHERE_API_KEY", cerebras: "CEREBRAS_API_KEY",
};

export function keyName(kind: CatalogKind, provider: string) {
  const id = AgentProvider.parse(provider);
  if (!agentProviders[kind].includes(id)) throw new Error("Unsupported agent provider.");
  if (kind === "codex") return "LEGIONCODE_OPENAI_KEY";
  if (kind === "opencode" && id === "google") return "GOOGLE_GENERATIVE_AI_API_KEY";
  return keyNames[id];
}

export function executableIdentity(path: string) {
  const resolved = realpathSync(path);
  const info = statSync(resolved);
  if (!info.isFile() || (info.mode & 0o022) ||
      (process.getuid && info.uid !== process.getuid() && info.uid !== 0))
    throw new Error("Choose a trusted executable.");
  accessSync(resolved, constants.X_OK);
  return JSON.stringify([resolved, info.dev, info.ino, info.size, info.mtimeMs]);
}
