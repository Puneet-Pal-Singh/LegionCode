import { profileFile, readDeviceProfile, stored } from "./device-profile";
import { openPrivate, sealPrivate } from "./protected-storage";
import { profileDirectory } from "./account-profile";
import { discoveryArguments, prepareShadowHome } from "./codex-profile-options";
import { DatabaseSync } from "node:sqlite";
import { readCodexCatalog } from "./local-codex-catalog";
import { app, dialog, shell } from "electron";
import { execFile } from "node:child_process";
import {
  accessSync,
  constants,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm, symlink } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { basename, isAbsolute, join, sep } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import {
  agentCommands, agentNames,
  CatalogModel,
  IntegrationId,
  CatalogResult,
  LocalProfilePreferences,
  discoveryVariablePattern,
  type CatalogKind,
  type ProfileCommand,
  type ProfileSnapshot,
} from "../shared/local-provider-profile";
import { agentBinary, inspectAgent, configuration } from "./agent-installation";
import { AgentGrant, executableIdentity, keyName } from "./agent-key-access";
import { geminiProfile } from "./gemini-profile";
import { AgentProvider } from "../shared/local-provider-profile";
import type { DesktopProviderCredentialStore } from "./desktop-provider-credential-store";
import { sameRuntimeCredentialReference } from "./runtime-credentials";
import { withVerifiedCodex } from "./local-codex-sign-in";

const run = promisify(execFile);
const home = () => app.getPath("home");
const directory = () => profileDirectory();
const expand = (path: string) =>
  path.startsWith("~/") ? join(home(), path.slice(2)) : path;
const displayPath = (path: string) =>
  path.startsWith(home() + sep) ? "~" + path.slice(home().length) : path;

const read = (kind: CatalogKind) => readDeviceProfile(directory(), kind);

function persist(kind: CatalogKind, data: z.infer<typeof stored>) {
  const target = profileFile(directory(), kind);
  const temporary = target + "." + crypto.randomUUID();
  writeFileSync(temporary, JSON.stringify(data), { mode: 0o600, flag: "wx" });
  renameSync(temporary, target);
}

function encrypt(value: string) {
  return sealPrivate(directory(), "agent", value).toString("base64");
}
function decrypt(value: string) {
  return openPrivate(directory(), "agent", Buffer.from(value, "base64"));
}

function readGrant(data: z.infer<typeof stored>) {
  return data.grant ? AgentGrant.parse(JSON.parse(decrypt(data.grant))) : undefined;
}

export function interactiveProfile(kind: CatalogKind, includeGrant = false) {
  const data = read(kind);
  const { prefs } = data;
  const grant = includeGrant ? readGrant(data) : undefined;
  return {
    enabled: prefs.enabled,
    chrome: kind === "claude" && prefs.chrome === true,
    grant,
    geminiHome: grant && kind === "antigravity" ? geminiProfile(directory()) : undefined,
    binary: agentBinary(kind, home(), expand(prefs.binary)),
    codexHome:
      kind === "codex"
        ? expand(prefs.shadow || prefs.home) || undefined
        : undefined,
  };
}

export function codexProfilePaths(prefs = read("codex").prefs) {
  return {
    binary: agentBinary("codex", home(), expand(prefs.binary)) ?? join(home(), ".local/bin/codex"),
    profileHome: expand(prefs.shadow || prefs.home) || undefined,
  };
}

// Accept the shared config link created by prepareShadowHome. Never read its
// contents or pass an arbitrary renderer-supplied file to the system shell.
function codexConfig(
  prefs: LocalProfilePreferences,
  reveal: boolean,
): NonNullable<ProfileSnapshot["config"]> {
  const shared = expand(prefs.home) || join(home(), ".codex");
  const active = codexProfilePaths(prefs).profileHome ?? shared;
  const file = join(active, "config.toml");
  const path = displayPath(file);
  try {
    if (!isAbsolute(active) || !isAbsolute(shared))
      return { path, state: "unavailable" };
    const entry = statSync(file, { throwIfNoEntry: false });
    if (!entry) return { path, state: "missing" };
    if (!entry.isFile()) return { path, state: "unavailable" };
    const target = realpathSync(file);
    if (
      target !== join(realpathSync(active), "config.toml") &&
      target !== join(realpathSync(shared), "config.toml")
    )
      return { path, state: "unavailable" };
    if (reveal) shell.showItemInFolder(target);
    return { path, state: "available" };
  } catch {
    return { path, state: "unavailable" };
  }
}

function geminiConfig(reveal: boolean): ProfileSnapshot["config"] {
  try {
    const root = geminiProfile(directory());
    const config = configuration("antigravity", root, reveal);
    return { ...config, path: displayPath(join(root, config.path.slice(2))) };
  } catch {
    return { state: "unavailable", path: "Gemini API key profile" };
  }
}

export async function localProviderProfile(
  kind: CatalogKind,
  command: ProfileCommand,
  store?: DesktopProviderCredentialStore | null,
): Promise<ProfileSnapshot> {
  if (command.action === "useProvider") {
    const { provider, enabled } = command;
    keyName(kind, provider);
    const data = read(kind);
    const original = data.grant;
    const previous = readGrant(data);
    const references = previous?.references.filter(r => r.providerId !== provider) ?? [];
    if (enabled) {
      if (kind === "opencode" && data.prefs.serverUrl)
        throw new Error("Clear the OpenCode server URL before linking a local key.");
      const binary = agentBinary(kind, home(), expand(data.prefs.binary));
      if (!binary || !store) throw new Error("Check the installation and protected storage.");
      const identity = executableIdentity(binary);
      const reference = await store.captureRuntimeCredentialReference(provider);
      if (!reference) throw new Error("Save the key in Providers first.");
      if (references.length && previous?.identity !== identity)
        throw new Error("The executable changed. Unlink existing providers before reconnecting.");
      const answer = await dialog.showMessageBox({
        message: "Use the saved " + provider + " key with " + agentNames[kind] + "?",
        detail: (kind === "opencode" ? "OpenCode can use this key for model discovery. " : "") + "New local CLI sessions can use this key, including tools run by the CLI. Only allow trusted projects and executables.\n\n" + realpathSync(binary),
        buttons: ["Cancel", "Use saved key"], cancelId: 0, defaultId: 0,
      });
      if (answer.response !== 1) throw new Error("Key access cancelled.");
      if (kind === "antigravity") geminiProfile(directory());
      const latest = read(kind);
      if (latest.grant !== original || latest.prefs.binary !== data.prefs.binary || executableIdentity(binary) !== identity)
        throw new Error("The installation changed. Refresh and try again.");
      latest.grant = encrypt(JSON.stringify({ identity, references: [...references, reference] }));
      persist(kind, latest);
    } else {
      data.grant = references.length ? encrypt(JSON.stringify({ ...previous, references })) : undefined;
      persist(kind, data);
    }
  } else if (command.action === "revealConfig" || command.action === "revealBinary") {
    // Resolved below from the active profile.
  } else if (command.action === "revealCodexConfig") {
    if (kind !== "codex") throw new Error("Select a Codex profile first.");
  } else if (command.action === "chooseBinary") {
    const picked = await dialog.showOpenDialog({
      title: `Select the installed ${kind} executable`,
      properties: ["openFile"],
    });
    if (!picked.canceled && picked.filePaths[0]) {
      const path = picked.filePaths[0];
      if (basename(path) !== agentCommands[kind])
        throw new Error(`Select an executable named ${agentCommands[kind]}.`);
      try {
        if (!isAbsolute(path) || !statSync(path).isFile()) throw new Error();
        accessSync(path, constants.X_OK);
        executableIdentity(path);
      } catch {
        throw new Error(`Select a runnable ${kind} file.`);
      }
      const data = read(kind);
      data.prefs.binary = path;
      persist(kind, data);
    }
  } else if (command.action === "login" || command.action === "logout") {
    if (kind !== "codex")
      throw new Error("Use the OpenCode CLI to manage accounts.");
    const { binary, profileHome } = codexProfilePaths();
    const answer = await dialog.showMessageBox({
      message:
        command.action === "logout"
          ? "Sign out of this Codex CLI account?"
          : "Open Codex account sign-in?",
      detail:
        "This changes the account used by the selected local Codex profile.",
      buttons: ["Cancel", "Continue"],
      cancelId: 0,
      defaultId: 1,
    });
    if (answer.response === 1)
      await withVerifiedCodex(
        async (exe, opts) => {
          await run(exe, [command.action], { ...opts, timeout: 180000 });
        },
        home(),
        directory(),
        binary,
        profileHome,
      );
  } else if (command.action !== "read") {
    const data = read(kind);
    if (command.action === "update") {
      if (command.changes.chrome !== undefined && kind !== "claude")
        throw new Error("Select Claude Code to change browser access.");
      if (command.changes.binary)
        throw new Error("Use the file chooser to select a binary.");
      for (const path of [command.changes.home, command.changes.shadow]) {
        if (path && !isAbsolute(expand(path)))
          throw new Error("Enter an absolute path or a path starting with ~/.");
      }
      if (command.changes.serverUrl) {
        if (kind === "opencode" && data.grant)
          throw new Error("Unlink local keys before setting a discovery server.");
        const url = new URL(command.changes.serverUrl);
        if (
          url.protocol !== "http:" ||
          url.hostname !== "127.0.0.1" ||
          !url.port ||
          url.username ||
          url.password ||
          url.pathname !== "/" ||
          url.hash ||
          url.search
        )
          throw new Error(
            "Enter a local server URL such as http://127.0.0.1:4096.",
          );
      }
      const next = { ...data.prefs, ...command.changes };
      if (kind === "codex") {
        if (command.changes.args !== undefined) discoveryArguments(next.args);
        if (
          next.shadow &&
          (command.changes.shadow !== undefined ||
            command.changes.home !== undefined)
        )
          prepareShadowHome(
            expand(next.home) || join(home(), ".codex"),
            expand(next.shadow),
          );
      }
      data.prefs = next;
    } else if (command.action === "setPassword") {
      data.password = command.value ? encrypt(command.value) : "";
    } else if (command.action === "setVariable") {
      data.variables = {
        ...data.variables,
        [command.name]: encrypt(command.value),
      };
    } else if (command.action === "removeVariable") {
      delete data.variables[command.name];
    }
    persist(kind, data);
  }
  const saved = read(kind);
  const { prefs, variables, password } = saved;
  const grant = readGrant(saved);
  const binary =
    agentBinary(kind, home(), expand(prefs.binary));
  if (command.action === "revealBinary" && binary) shell.showItemInFolder(binary);
  let lastActivity: string | null = null;
  let sessions: number | undefined;
  if (prefs.usageAccess && (kind === "codex" || kind === "opencode")) {
    const source =
      kind === "codex"
        ? join(
            codexProfilePaths(prefs).profileHome ?? join(home(), ".codex"),
            "session_index.jsonl",
          )
        : join(
            process.env.XDG_DATA_HOME || join(home(), ".local/share"),
            "opencode/opencode.db",
          );
    lastActivity =
      statSync(source, { throwIfNoEntry: false })?.mtime.toISOString() ?? null;
    if (kind === "opencode" && lastActivity && !prefs.serverUrl) {
      let db: DatabaseSync | undefined;
      try {
        db = new DatabaseSync(source, { readOnly: true });
        const table = db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('session_v2','session') ORDER BY name DESC LIMIT 1",
          )
          .get()?.name;
        if (table === "session_v2" || table === "session")
          sessions = Number(
            db.prepare(`SELECT COUNT(*) AS total FROM ${table}`).get()?.total,
          );
      } catch {
        /* Usage is optional when the CLI database is locked or incompatible. */
      } finally {
        db?.close();
      }
    }
  }
  return {
    linked: grant?.references.map(ref => AgentProvider.parse(ref.providerId)) ?? [],
    invalidLinks: !!grant && await (async () => {
      try {
        if (!binary || !store || grant.identity !== executableIdentity(binary)) return true;
        for (const ref of grant.references) {
          const current = await store.captureRuntimeCredentialReference(ref.providerId);
          if (!current || !sameRuntimeCredentialReference(ref, current)) return true;
        }
        return false;
      } catch { return true; }
    })(),
    binaryPath: binary ? displayPath(binary) : null,
    config:
      kind === "codex"
        ? codexConfig(prefs, command.action === "revealCodexConfig" || command.action === "revealConfig")
        : grant && kind === "antigravity"
          ? geminiConfig(command.action === "revealConfig")
          : configuration(kind, home(), command.action === "revealConfig"),
    prefs,
    variables: Object.keys(variables),
    passwordSet: Boolean(password),
    device: hostname(),
    lastActivity,
    sessions,
  };
}

export async function publicReviewCatalog(kind: "codex" | "opencode" = "opencode"): Promise<z.infer<typeof CatalogResult>> {
  try {
    const { prefs } = read(kind);
    if (kind === "codex") {
      if (!prefs.enabled) throw new Error();
      const { bundledAgentPath } = await import("./local-harness-turns");
      const { verifiedCodexCatalog } = await import("@legioncode/app-server/local-harness");
      const scratch = await mkdtemp(join(tmpdir(), "legion-catalog-"));
      try {
        const source = expand(prefs.shadow || prefs.home) || join(home(), ".codex");
        await symlink(join(source, "auth.json"), join(scratch, "auth.json"));
        const catalog = await verifiedCodexCatalog(bundledAgentPath(kind), path =>
          readCodexCatalog(path, { cwd: scratch, env: {
            HOME: scratch, CODEX_HOME: scratch, PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8",
          } }, ["-c", 'cli_auth_credentials_store="file"', "-c", 'model_provider="openai"']));
        if (!catalog.account) throw new Error();
        return { version: null, error: null, models: catalog.models.filter(model => !prefs.hidden.includes(model.id)) };
      } finally {
        await rm(scratch, { force: true, recursive: true });
      }
    }
    if (!prefs.enabled) return { version: null, models: [], error: "OpenCode reviews are disabled." };
    const { bundledAgentPath } = await import("./local-harness-turns");
    const { bundledFreeReviewModels } = await import("@legioncode/app-server/local-harness");
    const models = await bundledFreeReviewModels(bundledAgentPath("opencode"));
    return { version: null, error: null, models: models.filter(model => !prefs.hidden.includes(model.id))
      .map(model => ({ ...model, efforts: [], fast: false })) };
  } catch {
    return { version: null, models: [], error: kind === "codex" ? "Could not verify the Codex subscription catalog." : "Could not verify free OpenCode reviews. No patch was shared." };
  }
}

const inFlight = new Map<string, Promise<z.infer<typeof CatalogResult>>>();
export function localProviderCatalog(kind: CatalogKind, store?: DesktopProviderCredentialStore | null) {
  const profile = read(kind);
  const key = JSON.stringify([
    kind,
    profile.prefs.binary,
    profile.prefs.home,
    profile.prefs.shadow,
    profile.prefs.serverUrl,
    profile.prefs.usageAccess,
    profile.prefs.args,
    profile.grant,
    profile.password,
    profile.variables,
  ]);
  const existing = inFlight.get(key);
  if (existing) return existing;
  const task = discover(kind, profile, store)
    .catch(() => ({
      models: [],
      version: null,
      error: `Could not read the ${agentNames[kind]} CLI model catalog. Check the runtime settings and refresh.`,
    }))
    .finally(() => inFlight.delete(key));
  inFlight.set(key, task);
  return task;
}
async function discover(kind: CatalogKind, profile: z.infer<typeof stored>, store?: DesktopProviderCredentialStore | null) {
  let integrations: z.infer<typeof CatalogResult>["integrations"];
  let version: string | null = null;
  let models: CatalogModel[];
  let account: { label: string; plan: string | null } | null = null;
  let usage: { label: string; percent: number }[] = [];
  if (kind === "codex") {
    const { binary, profileHome } = codexProfilePaths(profile.prefs);
    const result = await withVerifiedCodex(
      async (exe, opts) => {
        const env = { ...opts.env, ...providerEnvironment(profile.variables) };
        const metadata = await readCodexCatalog(
          exe,
          { ...opts, env },
          discoveryArguments(profile.prefs.args),
        );
        version =
          (await run(exe, ["--version"], opts)).stdout
            .trim()
            .split(" ")
            .pop() ?? null;
        return metadata;
      },
      home(),
      directory(),
      binary,
      profileHome,
    );
    models = result.models;
    account = result.account;
  } else {
    const exe = agentBinary(kind, home(), expand(profile.prefs.binary));
    if (kind === "claude" || kind === "antigravity")
      return inspectAgent(kind, exe, home(), directory(), !profile.grant);
    if (!exe) throw new Error("OpenCode not found");
    const env: Record<string, string> = {
      HOME: home(),
      PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
      NO_COLOR: "1",
    };
    const grant = readGrant(profile);
    if (!grant) Object.assign(env, providerEnvironment(profile.variables));
    if (profile.password && profile.prefs.serverUrl)
      env.OPENCODE_SERVER_PASSWORD = decrypt(profile.password);
    const opts = {
      cwd: directory(),
      env,
      timeout: 20000,
      maxBuffer: 4 * 1024 * 1024,
      encoding: "utf8" as const,
    };
    const release = (await run(exe, ["--version"], opts)).stdout
      .trim()
      .match(/(?:^|\s)v?(\d+\.\d+\.\d+(?:-[\w.-]+)?)$/);
    version = release?.[1] ?? null;
    const flags = profile.prefs.serverUrl
      ? ["--server", profile.prefs.serverUrl]
      : Number(version?.split(".")[0]) >= 2
        ? ["--standalone"]
        : [];
    const cli = async (args: string[], modelsOnly = false) => {
      const childEnv = { ...env };
      if (grant && modelsOnly) {
        if (!store || profile.prefs.serverUrl) throw new Error("Local access unavailable.");
        const leases = await Promise.all(grant.references.map(ref => store.acquireRuntimeCredentialLease(ref)));
        if (read(kind).grant !== profile.grant || executableIdentity(exe) !== grant.identity)
          throw new Error("Provider access changed.");
        for (const lease of leases) {
          if (!lease.canDeliver() || !lease.reference || !lease.credential || lease.credential.connectionConfig)
            throw new Error("Provider access changed.");
          childEnv[keyName(kind, lease.reference.providerId)] = lease.credential.apiKey;
        }
      }
      return (await run(exe, [...flags, ...args], { ...opts, env: childEnv })).stdout;
    };
    if (Number(version?.split(".")[0]) >= 2) {
      if (!profile.prefs.serverUrl) {
        try {
          // Strip account labels, credential IDs and method details at the native boundary.
          const response = JSON.parse(await cli(["api", "GET", "/api/integration"]));
          const rows = z.object({ data: z.array(z.unknown()).max(2000) }).parse(response).data;
          const entry = z.object({
            id: IntegrationId, name: z.string().trim().min(1).max(160),
            connections: z.array(z.unknown()), methods: z.array(z.object({ type: z.string() })),
          });
          integrations = rows.flatMap(row => {
            const parsed = entry.safeParse(row);
            if (!parsed.success || !parsed.data.methods.some(m => m.type !== "env")) return [];
            const { id, name, connections } = parsed.data;
            return [{ id, name, connected: connections.length > 0 }];
          });
        } catch {
          // Older CLIs can still use the interactive login chooser.
        }
      }
      const modelPage = z
        .object({
          data: z.array(
            z.object({
              providerID: z.string(),
              id: z.string(),
              name: z.string(),
              enabled: z.boolean().optional(),
              variants: z.array(z.object({ id: z.string() })).optional(),
            }),
          ),
        })
        .parse(JSON.parse(await cli(["api", "GET", "/api/model"], true)));
      models = modelPage.data
        .filter((m) => m.enabled !== false)
        .map((m) => ({
          id: m.providerID + "/" + m.id,
          name: m.name,
          efforts: m.variants?.map((v) => v.id) ?? [],
          fast: false,
        }));
      if (profile.prefs.usageAccess) {
        try {
          const meter = z.object({ percent: z.number().finite() });
          const report = z
            .object({
              data: z
                .object({
                  go: z
                    .object({ rolling: meter, weekly: meter, monthly: meter })
                    .optional(),
                })
                .nullable(),
            })
            .parse(
              JSON.parse(
                await cli(["api", "GET", "/api/experimental/usage/limits"]),
              ),
            );
          if (report.data?.go)
            usage = Object.entries(report.data.go).map(([label, v]) => ({
              label,
              percent: v.percent,
            }));
        } catch {
          /* Account limits are optional and independent of model discovery. */
        }
      }
    } else {
      const lines = (await cli(["models"], true))
        .split(/\r?\n/)
        .map((line) => line.trim());
      const ids = [
        ...new Set(lines.filter((line) => /^[\w.-]+\/[\w./:@+-]+$/.test(line))),
      ];
      models = ids.map((id) => ({
        id,
        name: id.slice(id.indexOf("/") + 1),
        efforts: [],
        fast: false,
      }));
    }
    models.sort(
      (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
    );

  }
  return CatalogResult.parse({ version, models, account, usage, integrations, error: null });
}

function providerEnvironment(variables: Record<string, string>) {
  return Object.fromEntries(
    Object.entries(variables)
      .filter(([name]) => discoveryVariablePattern.test(name))
      .map(([name, value]) => [name, decrypt(value)]),
  );
}
