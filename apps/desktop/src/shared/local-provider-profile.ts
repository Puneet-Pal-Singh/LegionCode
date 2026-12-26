import { z } from "zod";

export const PROFILE_CHANNEL = "desktop:provider-profile";
export const CATALOG_CHANNEL = "desktop:harness-catalog";
export const CatalogKind = z.enum(["codex", "opencode", "claude", "antigravity"]);
export type CatalogKind = z.infer<typeof CatalogKind>;
export const agentNames = { codex: "Codex", claude: "Claude Code", antigravity: "Antigravity", opencode: "OpenCode" };
export const agentCommands = { codex: "codex", claude: "claude", antigravity: "agy", opencode: "opencode" };
const modelId = z.string().trim().min(1).max(256);
export const CatalogModel = z.object({
  id: modelId,
  name: z.string().max(256),
  efforts: z.array(z.string().max(32)).max(16),
  fast: z.boolean(),
});
export type CatalogModel = z.infer<typeof CatalogModel>;
export const IntegrationId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/);
export const CatalogResult = z.object({
  integrations: z.array(z.object({
    id: IntegrationId,
    name: z.string().min(1).max(160),
    connected: z.boolean(),
  })).max(2000).optional(),
  access: z.enum(["connected", "signed_out", "verify", "unknown"]).optional(),
  account: z
    .object({ label: z.string(), plan: z.string().nullable() })
    .nullable()
    .optional(),
  usage: z
    .array(z.object({ label: z.string(), percent: z.number() }))
    .optional(),
  version: z.string().nullable(),
  models: z.array(CatalogModel).max(20000),
  error: z.string().nullable(),
});
const ids = z.array(modelId).max(20000);
const path = z
  .string()
  .trim()
  .max(4096)
  .refine((value) => !value.includes("\0"), "Invalid path.");
export const LocalProfilePreferences = z
  .object({
    label: z.string().trim().min(1).max(80),
    enabled: z.boolean(),
    usageAccess: z.boolean(),
    chrome: z.boolean().optional(),
    serverUrl: z.string().max(2048),
    binary: path,
    home: path,
    shadow: path,
    args: z.string().max(4096),
    hidden: ids,
    favorites: ids,
    order: ids,
    custom: ids,
  })
  .strict();
export type LocalProfilePreferences = z.infer<typeof LocalProfilePreferences>;
export const defaultPreferences: LocalProfilePreferences = {
  label: "Codex",
  enabled: true,
  usageAccess: false,
  serverUrl: "",
  binary: "",
  home: "",
  shadow: "",
  args: "",
  hidden: [],
  favorites: [],
  order: [],
  custom: [],
};
export const discoveryVariablePattern = /^[A-Z][A-Z0-9_]+_(API_KEY|API_TOKEN|BASE_URL)$/;
const variableName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/);
export const AgentProvider = z.enum(["openai", "google", "anthropic", "openrouter", "groq", "mistral", "cerebras", "together", "cohere"]);
export type AgentProvider = z.infer<typeof AgentProvider>;
export const agentProviders: Record<CatalogKind, readonly AgentProvider[]> = {
  codex: ["openai"], claude: ["anthropic"], antigravity: ["google"], opencode: AgentProvider.options,
};
export const ProfileCommand = z.discriminatedUnion("action", [
  z
    .object({ action: z.enum(["read", "chooseBinary", "revealCodexConfig", "revealConfig", "revealBinary"]) })
    .strict(),
  z.object({ action: z.literal("useProvider"), provider: AgentProvider, enabled: z.boolean() }).strict(),
  z.object({ action: z.literal("setPassword"), value: z.string().max(4096) }),
  z.object({
    action: z.literal("update"),
    changes: LocalProfilePreferences.partial(),
  }),
  z.object({
    action: z.literal("setVariable"),
    name: variableName.regex(discoveryVariablePattern),
    value: z.string().min(1).max(16384),
  }),
  z.object({ action: z.literal("removeVariable"), name: variableName }),
  z.object({ action: z.enum(["login", "logout"]) }),
]);
export type ProfileCommand = z.infer<typeof ProfileCommand>;
export const ProfileSnapshot = z.object({
  binaryPath: z.string().nullable(),
  config: z
    .object({
      path: z.string(),
      state: z.enum(["available", "missing", "unavailable"]),
    })
    .optional(),
  passwordSet: z.boolean(),
  linked: z.array(AgentProvider).default([]),
  invalidLinks: z.boolean().default(false),
  prefs: LocalProfilePreferences,
  variables: z.array(variableName),
  device: z.string(),
  sessions: z.number().optional(),
  lastActivity: z.string().nullable(),
});
export type ProfileSnapshot = z.infer<typeof ProfileSnapshot>;

export function preferredModels(
  models: CatalogModel[],
  prefs: LocalProfilePreferences,
): CatalogModel[] {
  const byId = new Map(models.map((model) => [model.id, model]));
  for (const id of prefs.custom)
    if (!byId.has(id)) byId.set(id, { id, name: id, efforts: [], fast: false });
  const order = [...new Set([...prefs.order, ...byId.keys()])];
  return order.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
}
