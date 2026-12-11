import { app, dialog, safeStorage } from "electron";
import { execFile } from "node:child_process";
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import {
  CatalogModel, CatalogResult, LocalProfilePreferences, defaultPreferences,
  type CatalogKind, type ProfileCommand, type ProfileSnapshot,
} from "../shared/local-provider-profile";
import { withVerifiedCodex } from "./local-codex-sign-in";

const run = promisify(execFile);
const stored = z.object({
  prefs: LocalProfilePreferences, variables: z.record(z.string(), z.string()), password: z.string(),
});
const home = () => app.getPath("home");
const directory = () => app.getPath("userData");
const file = (kind: CatalogKind) => join(directory(), `provider-profile-${kind}.json`);
const expand = (path: string) => path.startsWith("~/") ? join(home(), path.slice(2)) : path;

function read(kind: CatalogKind): z.infer<typeof stored> {
  try { return stored.parse(JSON.parse(readFileSync(file(kind), "utf8"))); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("Could not read provider settings.");
    return { prefs: { ...defaultPreferences, label: kind === "codex" ? "Codex" : "OpenCode" }, variables: {}, password: "" };
  }
}

function persist(kind: CatalogKind, data: z.infer<typeof stored>) {
  const target = file(kind);
  writeFileSync(target + ".tmp", JSON.stringify(data), { mode: 0o600 });
  renameSync(target + ".tmp", target);
}

function encrypt(value: string) {
  if (!safeStorage.isEncryptionAvailable() ||
      (process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text"))
    throw new Error("The system credential store is unavailable.");
  return safeStorage.encryptString(value).toString("base64");
}
function decrypt(value: string) { return safeStorage.decryptString(Buffer.from(value, "base64")); }

export function codexProfilePaths() {
  const { prefs } = read("codex");
  return { binary: expand(prefs.binary) || join(home(), ".local/bin/codex"), profileHome: expand(prefs.shadow || prefs.home) || undefined };
}

export async function localProviderProfile(kind: CatalogKind, command: ProfileCommand): Promise<ProfileSnapshot> {
  if (command.action === "chooseBinary") {
    const picked = await dialog.showOpenDialog({ title: `Select the installed ${kind} executable`, properties: ["openFile"] });
    if (!picked.canceled && picked.filePaths[0]) {
      const path = picked.filePaths[0];
      if (basename(path) !== kind) throw new Error(`Select an executable named ${kind}.`);
      const data = read(kind);
      data.prefs.binary = path;
      persist(kind, data);
    }
  } else if (command.action === "login" || command.action === "logout") {
    if (kind !== "codex") throw new Error("Use the OpenCode CLI to manage accounts.");
    const { binary, profileHome } = codexProfilePaths();
    const answer = await dialog.showMessageBox({
      message: command.action === "logout" ? "Sign out of this Codex CLI account?" : "Open Codex account sign-in?",
      detail: "This changes the account used by the selected local Codex profile.",
      buttons: ["Cancel", "Continue"], cancelId: 0, defaultId: 1,
    });
    if (answer.response === 1) await withVerifiedCodex(async (exe, opts) => {
      await run(exe, [command.action], { ...opts, timeout: 180000 });
    }, home(), directory(), binary, profileHome);
  } else if (command.action !== "read") {
    const data = read(kind);
    if (command.action === "update") {
      if (command.changes.binary) throw new Error("Use the file chooser to select a binary.");
      for (const path of [command.changes.home, command.changes.shadow]) {
        if (path && !isAbsolute(expand(path))) throw new Error("Enter an absolute path or a path starting with ~/.");
      }
      if (command.changes.serverUrl) {
        const url = new URL(command.changes.serverUrl);
        if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port || url.username || url.password || url.pathname !== "/" || url.hash || url.search)
          throw new Error("Enter a local server URL such as http://127.0.0.1:4096.");
      }
      data.prefs = { ...data.prefs, ...command.changes };
    } else if (command.action === "setPassword") {
      data.password = command.value ? encrypt(command.value) : "";
    } else if (command.action === "setVariable") {
      data.variables = { ...data.variables, [command.name]: encrypt(command.value) };
    } else if (command.action === "removeVariable") {
      delete data.variables[command.name];
    }
    persist(kind, data);
  }
  const { prefs, variables, password } = read(kind);
  let lastActivity: string | null = null;
  if (prefs.usageAccess) {
    const source = kind === "codex" ? join(codexProfilePaths().profileHome ?? join(home(), ".codex"), "session_index.jsonl")
      : join(process.env.XDG_DATA_HOME || join(home(), ".local/share"), "opencode/opencode.db");
    lastActivity = statSync(source, { throwIfNoEntry: false })?.mtime.toISOString() ?? null;
  }
  return { prefs, variables: Object.keys(variables), passwordSet: Boolean(password), device: hostname(), lastActivity };
}

const rawCodex = z.object({ models: z.array(z.object({
  slug: z.string(), display_name: z.string(), visibility: z.string(),
  supported_reasoning_levels: z.array(z.object({ effort: z.string() })).optional(),
  additional_speed_tiers: z.array(z.string()).optional(),
})) });
const inFlight = new Map<string, Promise<z.infer<typeof CatalogResult>>>();
export function localProviderCatalog(kind: CatalogKind) {
  const profile = read(kind);
  const key = JSON.stringify([kind, profile.prefs.binary, profile.prefs.home, profile.prefs.shadow, profile.prefs.serverUrl, profile.password, profile.variables]);
  const existing = inFlight.get(key);
  if (existing) return existing;
  const task = discover(kind, profile).catch(() => ({
    models: [], version: null, error: `Could not read the ${kind === "codex" ? "Codex" : "OpenCode"} CLI model catalog. Check the runtime settings and refresh.`,
  })).finally(() => inFlight.delete(key));
  inFlight.set(key, task);
  return task;
}
async function discover(kind: CatalogKind, profile: z.infer<typeof stored>) {
  let version: string | null = null;
  let models: CatalogModel[];
  if (kind === "codex") {
    const { binary, profileHome } = codexProfilePaths();
    models = await withVerifiedCodex(async (exe, opts) => {
      const result = await run(exe, ["debug", "models"], { ...opts, timeout: 20000, maxBuffer: 16 * 1024 * 1024 });
      version = (await run(exe, ["--version"], opts)).stdout.trim().split(" ").pop() ?? null;
      return rawCodex.parse(JSON.parse(result.stdout)).models.filter(m => m.visibility === "list").map(m => ({
        id: m.slug, name: m.display_name, efforts: m.supported_reasoning_levels?.map(option => option.effort) ?? [],
        fast: m.additional_speed_tiers?.includes("fast") ?? false,
      }));
    }, home(), directory(), binary, profileHome);
  } else {
    const exe = profile.prefs.binary || [
      join(home(), ".opencode/bin/opencode"), "/opt/homebrew/bin/opencode", "/usr/local/bin/opencode", join(home(), ".local/bin/opencode"), "/usr/bin/opencode",
    ].find(path => existsSync(path));
    if (!exe) throw new Error("OpenCode not found");
    const env: Record<string, string> = { HOME: home(), PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin", NO_COLOR: "1" };
    for (const [name, value] of Object.entries(profile.variables)) {
      // Only provider credentials and endpoints belong in a discovery subprocess.
      if (/^[A-Z][A-Z0-9_]+_(API_KEY|API_TOKEN|BASE_URL)$/.test(name)) env[name] = decrypt(value);
    }
    if (profile.password && profile.prefs.serverUrl) env.OPENCODE_SERVER_PASSWORD = decrypt(profile.password);
    const opts = { cwd: directory(), env, timeout: 20000, maxBuffer: 4 * 1024 * 1024, encoding: "utf8" as const };
    const release = (await run(exe, ["--version"], opts)).stdout.trim().match(/(?:^|\s)v?(\d+\.\d+\.\d+(?:-[\w.-]+)?)$/);
    version = release?.[1] ?? null;
    const flags = profile.prefs.serverUrl ? ["--server", profile.prefs.serverUrl] : Number(version?.split(".")[0]) >= 2 ? ["--standalone"] : [];
    const result = await run(exe, [...flags, "models"], opts);
    const ids = new Set(result.stdout.split(/\r?\n/).map(line => line.trim()).filter(line => /^[\w.-]+\/[\w./:@+-]+$/.test(line)));
    const names = openCodeNames();
    models = [...ids].map(id => ({ id, name: names.get(id) || id.slice(id.indexOf("/") + 1), efforts: [], fast: false }))
      .sort((a,b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }
  return CatalogResult.parse({ version, models, error: null });
}
function openCodeNames() {
  const names = new Map<string,string>();
  try {
    const path = join(process.env.XDG_CACHE_HOME || join(home(), ".cache"), "opencode/models.json");
    if (statSync(path).size > 32 * 1024 * 1024) return names;
    const cache = JSON.parse(readFileSync(path, "utf8")) as Record<string,{models?: Record<string,{name?:string}>}>;
    for (const [provider, entry] of Object.entries(cache))
      for (const [id, model] of Object.entries(entry.models ?? {}))
        if (typeof model.name === "string") names.set(provider + "/" + id, model.name);
  } catch { /* Names are optional. The CLI owns membership. */ }
  return names;
}
