import type { CloudEnvironmentDefinition, CloudInspectionResult } from "@repo/platform-protocol";
import { setupHeading, type SetupMessage } from "./cloudEnvironmentSetup.js";

// The model chooses a recipe per repository. Neither its text nor repository
// instructions become executable shell or change the user's access settings.
const recipes = {
  pnpm: [
    "test -f pnpm-lock.yaml",
    // Use the project's exact pnpm release without modifying global tools.
    'manager=$(node -e \'const version = JSON.parse(require("node:fs").readFileSync("package.json","utf8")).packageManager || "pnpm@9.0.0"; if (!/^pnpm@[0-9]+[.][0-9]+[.][0-9]+$/.test(version)) process.exit(1); console.log(version)\')',
    'tools=$(mktemp -d)',
    'npm install --prefix "$tools" --no-fund --no-audit --ignore-scripts "$manager"',
    '"$tools/node_modules/.bin/pnpm" install --ignore-scripts --frozen-lockfile --package-import-method=copy',
    '"$tools/node_modules/.bin/pnpm" list --depth 0',
  ],
  npm: ["test -f package-lock.json", "npm ci --ignore-scripts --no-audit --no-fund", "npm ls --depth=0"],
  python: ["test -f requirements.txt", "python3 -m pip install --only-binary=:all: --target .python-packages -r requirements.txt",
    "PYTHONPATH=.python-packages python3 -m pip check"],
  go: ["test -f go.mod", 'export GOMODCACHE="$PWD/.go-modules"', "go mod download", "go mod verify"],
  cargo: ["test -f Cargo.lock", 'export CARGO_HOME="$PWD/.cargo-cache"', "cargo fetch --locked", "cargo metadata --offline --locked >/dev/null"],
  static: ["test ! -e package.json && test ! -e pyproject.toml && test ! -e requirements.txt && test ! -e go.mod && test ! -e Cargo.toml || exit 1",
    'test -n "$(ls -A)"'],
} as const;
type Recipe = keyof typeof recipes;
const isRecipe = (value: string): value is Recipe => Object.hasOwn(recipes, value);

type Request = { workspaceId: string; id: string; revision: string | null; prompt: string; expires: number };
// Only a new, private setup explicitly started in this client can publish.
// Opening a transcript, resuming a draft or pasting a prompt grants nothing.
const launches = new Map<string, Request>();

export function beginAutomaticSetup(sessionId: string, workspaceId: string, id: string, revision: string | null,
  draft: CloudEnvironmentDefinition) {
  const roots = draft.repositories.map(({ owner, name }, i) => (i ? "cloud-repos/" : "") + owner + "/" + name + (i ? "" : " (root)"));
  const prompt = [
    setupHeading(draft.name),
    "Set up and publish a private environment for " + roots.join(", ") + ".",
    "Use the Cloud setup skill to inspect each checkout and choose the installer. Publish only after verification.",
  ].join("\n");
  for (const [key, request] of launches) if (request.expires <= Date.now()) launches.delete(key);
  launches.set(sessionId, { id, workspaceId, revision, prompt, expires: Date.now() + 30 * 60_000 });
  return prompt;
}

export function pendingSetup(sessionId?: string) {
  return sessionId ? launches.get(sessionId) : undefined;
}

export function canRetrySetup(draft: CloudEnvironmentDefinition, messages?: readonly SetupMessage[]) {
  const first = messages?.find(message => message.role === "user");
  return first?.content.startsWith(setupHeading(draft.name) + "\nSet up and publish a private environment for ") &&
    !draft.access?.secrets.length && !draft.access?.variables.length &&
    (!draft.installScript || draft.installScript.startsWith("set -eo pipefail\n(\ncd '.'\n"));
}

export function takeSetup(sessionId: string, workspaceId: string, revision: string | null, id: string,
  draft: CloudEnvironmentDefinition, pin: Extract<CloudInspectionResult, { kind: "describe" }>,
  messages: readonly SetupMessage[], outcome: string) {
  const launch = launches.get(sessionId);
  if (!launch) return;
  launches.delete(sessionId);
  const last = messages.at(-1);
  const requests = messages.filter(message => message.role === "user");
  if (outcome !== "completed" || launch.expires <= Date.now() || launch.workspaceId !== workspaceId || launch.id !== id ||
      launch.revision !== revision || pin.setupEnvironmentId !== id || !pin.snapshotId ||
      pin.revisions?.length !== draft.repositories.length || requests.length !== 1 ||
      requests[0]?.content !== launch.prompt || last?.role !== "assistant") return;
  // A model may place the final directive after its evidence on the same line.
  // Accept only a complete final sentence with a single unambiguous directive.
  const answer = last.content.trim().replace(/[*`]/g, "");
  if (answer.match(/\bsetup:/gi)?.length !== 1) return;
  const selected = /(?:^|[.!?\n]\s*)setup:\s*([a-z, ]+)\.?$/i.exec(answer)?.[1]?.toLowerCase().split(",").map(s => s.trim());
  if (!selected || selected.length !== draft.repositories.length || !selected.every(isRecipe)) return;
  const commands = selected.map((recipe, i) => {
    const repo = draft.repositories[i]!;
    // Repository path parts are validated by CloudEnvironmentDefinitionSchema.
    const root = i ? "cloud-repos/" + repo.owner + "/" + repo.name : ".";
    return ["(", "cd '" + root + "'", ...recipes[recipe], ")"].join("\n");
  });
  return {
    ...draft,
    description: "Private setup for " + draft.repositories.map(repo => repo.name).join(", ").slice(0, 550),
    installScript: ["set -eo pipefail", ...commands].join("\n"),
    startInstructions: draft.repositories.map((repo, i) =>
      (i ? "cloud-repos/" + repo.owner + "/" + repo.name : "Workspace root") + " · " + selected[i] +
      (selected[i] === "python" ? " (set PYTHONPATH to .python-packages)" :
       selected[i] === "go" ? " (set GOMODCACHE to $PWD/.go-modules)" :
       selected[i] === "cargo" ? " (set CARGO_HOME to $PWD/.cargo-cache)" : "")).join("\n"),
  };
}
