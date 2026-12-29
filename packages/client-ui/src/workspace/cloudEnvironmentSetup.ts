import type { AppServerClient, HostedWorkspaceConfiguration, HostedWorkspaceSelection } from "@legioncode/sdk";
import type { CloudEnvironmentCatalog, CloudEnvironmentDefinition, CloudInspectionResult } from "@repo/platform-protocol";

export type SetupMessage = { role: string; content: string };

export function nextEnvironmentName(primary: string, catalog: CloudEnvironmentCatalog) {
  const names = new Set(catalog.environments.flatMap(item => [item.draft.name.toLowerCase(), item.published?.name.toLowerCase()]));
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? "" : "-" + n;
    const name = primary.slice(0, 80 - suffix.length) + suffix;
    if (!names.has(name.toLowerCase())) return name;
  }
}

type SetupClient = Pick<AppServerClient, "readHostedWorkspaceConfiguration"> &
  Partial<Pick<AppServerClient, "listHostedWorkspaces" | "selectHostedWorkspace" | "listRepositories">>;

export async function resolveSetupTarget(client: SetupClient, config: HostedWorkspaceConfiguration,
  workspaceId: string, primary: CloudEnvironmentDefinition["repositories"][number]) {
  if (primary.id === config.repository.providerRepoId) return { workspaceId, config };
  if (!client.listHostedWorkspaces || !client.selectHostedWorkspace) throw new Error("Cloud project selection unavailable");
  const { owner, name } = primary;
  const { workspaces } = await client.listHostedWorkspaces();
  const existing = workspaces.find(item => item.workspace.status === "active" && item.repository.providerRepoId === primary.id);
  let branch = existing?.workspace.lastSelectedBranch;
  const seen = new Set<number>();
  for (let page = 1; !branch && client.listRepositories; page++) {
    const { repositories } = await client.listRepositories({ type: "all", sort: "updated", perPage: 100, page });
    branch = repositories.find(repo => String(repo.id) === primary.id)?.default_branch;
    const previous = seen.size;
    for (const repo of repositories) seen.add(repo.id);
    if (repositories.length < 100 || previous === seen.size) break;
  }
  if (!branch) throw new Error("Primary branch unavailable");
  const selection = await client.selectHostedWorkspace({ repository: { owner, name }, selectedBranch: branch });
  if (selection.repository.providerRepoId !== primary.id) throw new Error("Repository changed");
  const target = await client.readHostedWorkspaceConfiguration({ workspaceId: selection.workspaceId, includeEnvironments: true });
  if (target.repository.providerRepoId !== primary.id || target.catalog?.revision !== config.catalog?.revision)
    throw new Error("Setup target changed");
  return { workspaceId: selection.workspaceId, config: target, selection };
}

export type SetupChat = { workspaceId: string; selection?: HostedWorkspaceSelection; sessionId: string; title: string; repository: string; prompt: string };
// Only the explicit setup action can issue this one-use launch. Never infer
// permission to submit from pasted text, transcript content or a restored draft.
export function createSetupLaunch(prompt: string, repository: string) {
  let pending = true;
  const expires = Date.now() + 60_000;
  return {
    repository,
    matches(input: string) { return input === prompt; },
    cancel() { pending = false; },
    claim(input: string) {
      const ready = pending && Date.now() < expires && input === prompt;
      pending = false;
      return ready;
    },
  };
}
export type SetupLaunch = ReturnType<typeof createSetupLaunch>;

// A title narrows the lookup but is never sufficient to reclassify a task.
// Earlier setup checkouts predate the draft ID and require a matching catalog entry.
export async function resolveSetupChat(
  client: Pick<AppServerClient, "readHostedWorkspaceConfiguration">,
  workspaceId: string, pin: CloudInspectionResult | undefined, title: string,
) {
  if (pin?.kind !== "describe" || !pin.repositories.length || (!pin.setupEnvironmentId && pin.name)) return;
  const config = await client.readHostedWorkspaceConfiguration({ workspaceId, includeEnvironments: true });
  return matchSetupChat(config, pin, title);
}

export function matchSetupChat(config: HostedWorkspaceConfiguration, pin: Extract<CloudInspectionResult, { kind: "describe" }>, title: string) {
  const entry = config.catalog?.environments.find(item => pin.setupEnvironmentId
    ? item.id === pin.setupEnvironmentId
    : "Set up " + item.draft.name === title);
  if (!entry) return;
  const repos = entry.draft.repositories;
  const matches = config.repository.providerRepoId === repos[0]?.id && repos.length === pin.repositories.length &&
    repos.every((repo, index) => repo.owner + "/" + repo.name === pin.repositories[index]);
  return { entry, matches, pin };
}

export const setupHeading = (name: string) => "Cloud environment setup · " + name;

function setupHeader(draft: CloudEnvironmentDefinition) {
  const roots = draft.repositories.map(({ owner, name }, i) => i ? "cloud-repos/" + owner + "/" + name : owner + "/" + name + " (workspace root)");
  return setupHeading(draft.name) + "\nInspect these checked-out repositories: " + roots.join(", ") + ".";
}

export function setupRequest(draft: CloudEnvironmentDefinition) {
  return [
    setupHeader(draft) + " Follow repository instructions and preserve existing work. Reuse current checkout evidence. Check Git only if required or the evidence is missing or stale.",
    "Check OS, architecture, available disk, CPU and memory limits, including cgroup limits where readable. Use a bounded job count and check space before large downloads. Don't enumerate credentials.",
    "Compare project version pins and lockfiles with installed tools. Use approved command tools to prepare dependencies and verify the build. Check the workspace is writable, and keep caches and binaries in a new workspace subdirectory. Use copies of manifests if tools could change them.",
    "Run the exact proposed installer again with the populated cache where safe. Verify tool versions in a fresh shell using the start instructions. If setup could have changed tracked files, verify the affected paths. Report each command and result with sensitive arguments redacted, failures, retries, disk usage, persisted files and gaps.",
    "Identify required services, package registries and missing configuration. Ask for missing non-secret information. Never ask for secrets in the chat. Stop rather than bypassing network or access controls.",
    "Keep the setup private. No repository edits, tests or fixtures added or changed, Git mutations, delegation, publication, permission changes or secrets. Keep planning and architecture documents out of Git. Respect the project’s commit rules for any later work.",
    "Propose a repeatable Bash installer using relative paths. It runs at the root without Git metadata or credentials. Only new workspace files persist. Pin versions, verify downloads, avoid global writes and use workspace-relative caches. Explain how to start services and confirm readiness. State what you actually tested and what remains unverified.",
    "Fill in a short description, the install script and startup instructions. End with one fenced json block using these fields for review.",
    JSON.stringify({ cloudEnvironment: draft.name, description: "", installScript: "", startInstructions: "" }),
  ].join("\n");
}

// A reply can propose text for review. It cannot set repository access, save,
// publish, authorize execution, or act as evidence that a command succeeded.
export function setupSuggestion(messages: readonly SetupMessage[] | undefined, draft: CloudEnvironmentDefinition) {
  const first = messages?.find(message => message.role === "user")?.content;
  // A proposal belongs to the original setup request and its ordered repository list.
  const header = setupRequest(draft).split("\n", 2).join("\n");
  const legacy = setupHeader(draft) + " Confirm each revision, branch, status, diffs and repository instructions. Preserve existing work.";
  if (!first?.startsWith(header + "\n") && !first?.startsWith(legacy + "\n")) return;
  const last = messages?.at(-1);
  if (last?.role !== "assistant" || typeof last.content !== "string") return;
  const tail = last.content.slice(-24000).trimEnd();
  const fence = "```";
  const start = tail.lastIndexOf(fence + "json");
  if (start < 0 || !tail.endsWith(fence)) return;
  const json = tail.slice(start + fence.length + 4, -fence.length);
  try {
    const value: unknown = JSON.parse(json);
    if (!value || typeof value !== "object" ||
        !("cloudEnvironment" in value) || value.cloudEnvironment !== draft.name ||
        !("installScript" in value) || typeof value.installScript !== "string" || value.installScript.length > 8192 ||
        !("startInstructions" in value) || typeof value.startInstructions !== "string" || value.startInstructions.length > 4096 ||
        (!value.installScript.trim() && !value.startInstructions.trim())) return;
    const description = "description" in value && typeof value.description === "string" ? value.description.trim() : "";
    if (description.length > 600 || [description, value.installScript, value.startInstructions].some(field => field.includes("\0"))) return;
    return { installScript: value.installScript, startInstructions: value.startInstructions,
      ...(description && !draft.description?.trim() ? { description } : {}) };
  } catch {
    return;
  }
}
