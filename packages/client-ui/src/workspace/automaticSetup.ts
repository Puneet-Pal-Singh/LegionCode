import { setupPrompt } from "@legioncode/sdk/cloud-skills";
import type { CloudEnvironmentDefinition, CloudInspectionResult } from "@repo/platform-protocol";
import { setupHeading, type SetupMessage } from "./cloudEnvironmentSetup.js";

// The model chooses a recipe per repository. Neither its text nor repository
// instructions become executable shell or change the user's access settings.
const pnpm = [
  "test -f pnpm-lock.yaml",
  'manager=$(node -p \'JSON.parse(require("node:fs").readFileSync("package.json","utf8")).packageManager ?? ""\')',
  'if [ -z "$manager" ] && command -v pnpm >/dev/null; then manager="pnpm@$(pnpm -v)"; fi',
  '[[ "$manager" =~ ^pnpm@[0-9]+[.][0-9]+[.][0-9]+([+]sha(224|256|384|512)[.][a-fA-F0-9]+)?$ ]] || { echo "Expected a pinned pnpm version" >&2; exit 1; }',
  'set -- "${manager%%+*}"',
  // Prefer a project version file, then a numeric engine or a single CI
  // version. Without a pin, use the runtime already installed in the sandbox.
  'version=$(node -e \'',
  '  const fs = require("node:fs"), read = file => fs.readFileSync(file,"utf8")',
  '  const pin = [".node-version",".nvmrc"].find(file => fs.existsSync(file))',
  '  const numeric = /^v?([0-9]+(?:[.][0-9]+){0,2})(?:[.]x)?$/',
  '  const engine = JSON.parse(read("package.json")).engines?.node',
  '  if (pin || numeric.test(engine)) console.log((pin ? read(pin).trim() : engine).match(numeric)?.[1] ?? "")',
  '  else if (fs.existsSync(".github/workflows")) {',
  '    const versions = new Set()',
  '    for (const file of fs.readdirSync(".github/workflows").filter(f => /[.]ya?ml$/.test(f))) {',
  '      const path = ".github/workflows/" + file, stat = fs.lstatSync(path)',
  '      if (!stat.isFile() || stat.size > 128000) continue',
  '      for (const match of read(path).matchAll(/^ +node-version: +["\\x27]?([^"\\x27\\s]+)["\\x27]? *$/gm)) versions.add(match[1])',
  '    }',
  '    if (versions.size === 1) console.log([...versions][0].match(numeric)?.[1] ?? "")',
  '  }',
  '\')',
  'if [ -n "$version" ]; then',
  '  platform=$(node -p \'"node-" + process.platform + "-" + process.arch\')',
  '  set -- "$@" "$platform@$version"',
  "fi",
  // Keep tools relocatable with the checkout. Never include caches in a snapshot.
  'tools="$PWD/.legion-tools"',
  'mkdir "$tools"',
  'cache=$(mktemp -d)',
  'npm install --prefix "$tools" --cache "$cache" --no-fund --no-audit --ignore-scripts "$@"',
  'export PATH="$tools/node_modules/.bin:$PATH"',
  "node -v",
  "pnpm -v",
  'pnpm install --ignore-scripts --frozen-lockfile --package-import-method=copy --store-dir "$cache/store" --reporter=append-only',
  "pnpm list --depth 0",
] as const;

const recipes = {
  pnpm: ["install_pnpm"],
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

export function beginAutomaticSetup(sessionId: string, workspaceId: string, id: string, revision: string | null) {
  const prompt = setupPrompt;
  for (const [key, request] of launches) if (request.expires <= Date.now()) launches.delete(key);
  launches.set(sessionId, { id, workspaceId, revision, prompt, expires: Date.now() + 30 * 60_000 });
  return prompt;
}

export function matchesAutomaticSetup(input: string, draft: CloudEnvironmentDefinition) {
  if (input === setupPrompt) return true;
  const roots = draft.repositories.map(({ owner, name }, i) => (i ? "cloud-repos/" : "") + owner + "/" + name + (i ? "" : " (root)"));
  // Only collapse exact historical requests. Preserve all user edits.
  return input === [
    setupHeading(draft.name),
    "Set up and publish a private environment for " + roots.join(", ") + ".",
    "Use the Cloud setup skill to inspect each checkout and choose the installer. Publish only after verification.",
    ...(roots.length === 1 ? ["Verify the Web build if supported."] : []),
  ].join("\n");
}

export function pendingSetup(sessionId?: string) {
  return sessionId ? launches.get(sessionId) : undefined;
}

export function canRetrySetup(draft: CloudEnvironmentDefinition, messages?: readonly SetupMessage[]) {
  const first = messages?.find(message => message.role === "user");
  return matchesAutomaticSetup(first?.content ?? "", draft) &&
    !draft.access?.secrets.length && !draft.access?.variables.length &&
    (!draft.installScript || !!setupChecks(draft) || draft.installScript.startsWith("set -eo pipefail\n(\ncd '.'\n"));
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
  const selected = setupInstallers(last.content, draft.repositories.length);
  if (selected) return recipeDraft(draft, selected.installers, selected.web);
}

export function setupInstallers(content: string, count: number) {
  // A model may place the final directive after its evidence on the same line.
  // Accept only a complete final sentence with a single unambiguous directive.
  const answer = content.trim().replace(/[*`]/g, "");
  if (answer.match(/\bsetup:/gi)?.length !== 1) return;
  const selected = /(?:^|[.!?\n]\s*)setup:\s*([a-z, ]+)\.?$/i.exec(answer)?.[1]?.toLowerCase().split(",").map(s => s.trim());
  if (!selected || selected.length !== count || !selected.every(isRecipe)) return;
  const targets = answer.split(/\r?\n/).filter(line => /^\s*web:/i.test(line));
  if (!targets.length) return { installers: selected };
  const web = targets[0]!.trim().slice(4).trim();
  if (targets.length !== 1 || count !== 1 || selected[0] !== "pnpm" || !webDirectory(web)) return;
  return { installers: selected, web };
}

function webDirectory(path: string) {
  return path === "." || (path.length <= 240 && path.split("/").every(part => /^[a-zA-Z0-9_][\w.-]*$/.test(part)));
}

// The builder already binds the checkout to the inspected commits. Validate
// the app inside that sandbox, without listing or downloading another tree.
function webProbe(directory: string) {
  if (!webDirectory(directory)) throw new Error("Invalid Web directory");
  return [
    'cp -a . "$cache/check"',
    'cd -P "$cache/check/' + directory + '"',
    'test "$PWD" = "$(cd -P "$cache/check" && pwd)' + (directory === "." ? "" : "/" + directory) + '"',
    "node --input-type=module <<'CHECK_APP'",
    'import { readFileSync } from "node:fs"',
    'const { scripts } = JSON.parse(readFileSync("package.json", "utf8"))',
    'if (!/^(?:tsc (?:-b|--noEmit) && )?vite build$/.test(scripts?.build) || scripts.prebuild || scripts.postbuild) throw Error("Review this build script before running it")',
    "CHECK_APP",
    "pnpm run build",
    "test -s dist/index.html",
    "node --input-type=module <<'CHECK_WEB'",
    'import { createServer } from "vite"',
    'const server = await createServer({ optimizeDeps: { noDiscovery: true }, server: { host: "127.0.0.1", strictPort: false, open: false, watch: null } })',
    "try {",
    "  await server.listen()",
    "  const url = server.resolvedUrls.local[0]",
    '  const page = await fetch(url, { redirect: "error" })',
    '  if (!page.ok) throw Error("Web page unavailable")',
    '  const scripts = (await page.text()).match(/<script\\s[^>]*>/gi) ?? []',
    '  const entries = scripts.filter(tag => /\\stype=["\\x27]module["\\x27]/i.test(tag))',
    '    .map(tag => tag.match(/\\ssrc=["\\x27]((?:[.]?\\/)?[\\w./-]+\\.[jt]sx?)["\\x27]/i)?.[1]).filter(Boolean)',
    '  if (entries.length !== 1) throw Error("Expected one browser entry")',
    '  const target = new URL(entries[0], url)',
    '  if (target.origin !== new URL(url).origin) throw Error("Expected local browser entry")',
    '  const entry = await fetch(target, { redirect: "error" })',
    '  if (!entry.ok || !(await entry.text()).includes("createRoot")) throw Error("React entry unavailable")',
    "} finally { await server.close() }",
    "process.exit(0)",
    "CHECK_WEB",
  ];
}

function recipeDraft(draft: CloudEnvironmentDefinition, selected: Recipe[], web?: string) {
  const installScript = installation(selected, draft, web);
  if (installScript.length > 8192) return;
  return {
    ...draft,
    description: "Private setup for " + draft.repositories.map(repo => repo.name).join(", ").slice(0, 550),
    installScript,
    startInstructions: draft.repositories.map((repo, i) =>
      (i ? "cloud-repos/" + repo.owner + "/" + repo.name : "Workspace root") + " · " + selected[i] +
      (selected[i] === "pnpm"
        ? '\nIn this repository, start each shell with export PATH="$PWD/.legion-tools/node_modules/.bin:$PATH". Check node -v and pnpm -v.' +
          (web ? "\nRun cd " + web + " then pnpm run build or pnpm exec vite --host 127.0.0.1 for local development." : "")
        : selected[i] === "python" ? " (set PYTHONPATH to .python-packages)" :
       selected[i] === "go" ? " (set GOMODCACHE to $PWD/.go-modules)" :
       selected[i] === "cargo" ? " (set CARGO_HOME to $PWD/.cargo-cache)" : "")).join("\n"),
  };
}

function installation(selected: Recipe[], draft: CloudEnvironmentDefinition, web?: string) {
  const commands = selected.map((recipe, i) => {
    const repo = draft.repositories[i]!;
    const root = i ? "cloud-repos/" + repo.owner + "/" + repo.name : ".";
    return ["(", "cd '" + root + "'", ...recipes[recipe], ...(web ? webProbe(web) : []), ")"].join("\n");
  });
  const helpers = selected.includes("pnpm")
    ? ["install_pnpm() {", ...pnpm.map(line => "  " + line), "}"] : [];
  return ["set -eo pipefail", ...helpers, ...commands].join("\n");
}

// Recognize complete generated scripts only. Never display arbitrary draft text as verified commands.
export function setupChecks(draft: CloudEnvironmentDefinition) {
  const blocks = draft.installScript.split("\n(\n").slice(1);
  const names = Object.keys(recipes).filter(isRecipe);
  const web = /^cd -P "\$cache\/check\/([^"\n]+)"$/m.exec(draft.installScript)?.[1];
  if (web && (blocks.length !== 1 || !webDirectory(web))) return;
  const selected: Recipe[] = web ? ["pnpm"] :
    blocks.flatMap(block => names.filter(name => block.endsWith("\n" + recipes[name].join("\n") + "\n)")));
  if (selected.length !== draft.repositories.length || installation(selected, draft, web) !== draft.installScript) return;
  const commands = selected.every(name => name === "static") ? undefined :
    selected.length === 1 && selected[0] === "pnpm"
      ? ["(", "set -eo pipefail", ...pnpm, ")"].join("\n")
      : installation(selected, draft);
  const checks = selected.map(name => recipes[name].flatMap<string>(line => line === "install_pnpm" ? [...pnpm] : [line])
    .filter(line => /^(?:node -v|pnpm |npm ci|npm ls|python3 |PYTHONPATH=|go |cargo |test -n )/.test(line))
    .concat(web ? ["pnpm run build in " + web, "test -s dist/index.html", "Vite page and React entry point"] : []));
  return { commands, checks };
}
