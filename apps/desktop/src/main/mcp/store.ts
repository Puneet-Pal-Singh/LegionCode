import { profileDirectory } from "../account-profile";
import { safeStorage } from "electron";
import { readFileSync, renameSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { getDesktopProtectedProfilePath, prepareDesktopPrivateDirectory } from "../desktop-private-profile";
import { z } from "zod";
import { allowsMcp, command, maskedMcpValue as hidden, server, variable, type Configuration, type Draft, type McpReply, type Server } from "../../shared/mcp";
import type { LocalMcpScope } from "@legioncode/execution-engine/runtime/desktop/LocalMcpWorker";
import { contentRequest, pickerRequest, type ContentReply, type PickerReply, type PickerRequest } from "../../shared/mcp-content";
import { browseContent } from "./content";
import { grant, refresh, signIn, type Grant } from "./oauth";
import { discover, invoke, McpProblem } from "./connection";
import { ActivityLog, type OperationName } from "./activity";
import { McpPool } from "./pool";

const stored = server.extend({ grant: grant.optional() }).array().max(24);
const settings = z.object({ servers: stored, gatewayEnabled: z.boolean() });
type Entry = Server & { grant?: Grant };


function mapConfig(config: Configuration, map: (value: string, key: string) => string): Configuration {
  const entries = (values: Record<string,string>) =>
    Object.fromEntries(Object.entries(values).map(([k,v]) => [k, map(v,k)]));
  if (config.type === "http") return { ...config, url: map(config.url, ":url"), headers: entries(config.headers) };
  return { ...config, command: map(config.command, ":command"),
    ...(config.cwd ? { cwd: map(config.cwd, ":cwd") } : {}),
    args: config.args.map((arg,i) => map(arg, ":" + i)), env: entries(config.env) };
}

function publicServer({ grant: credentials, ...entry }: Entry): Server {
  return server.parse({ ...entry, signedIn: !!credentials });
}

function visible(entry: Entry): Server {
  const config = mapConfig(entry.config, (value, key) => {
    if (value.includes(":-")) return hidden;
    if (!value || !value.replace(variable, "").replace(/^Bearer $/i, "")) return value;
    if (key === ":cwd" || key === ":command") return value;
    if (key === ":url" && !/[?#@]/.test(value)) return value;
    return hidden;
  });
  return { ...publicServer(entry), config };
}

function disabled(entry: Draft, previous?: Server): Server {
  const saved = new Map<string,string>();
  const prior = previous?.config;
  const next = entry.config;
  // A masked field is a reference to a value at this specific destination.
  // Never let an edit forward stored headers or environment to a new target.
  if (prior && (
    (prior.type === "http" && next.type === "http" && !!next.loginEnv === !!prior.loginEnv && (next.url === hidden || next.url === prior.url)) ||
    (prior.type === "stdio" && next.type === "stdio" && (next.command === hidden || next.command === prior.command) &&
      (next.cwd === hidden || next.cwd === prior.cwd) && !!next.loginEnv === !!prior.loginEnv &&
      next.args.length === prior.args.length && next.args.every((arg, i) => arg === hidden || arg === prior.args[i]))
  )) {
    mapConfig(prior, (value,key) => { saved.set(key,value); return value; });
  }
  const config = mapConfig(entry.config, (value,key) => {
    if (value !== hidden) return value;
    const old = saved.get(key);
    if (!old) throw new McpProblem("Re-enter masked fields when changing a command, arguments or endpoint.");
    return old;
  });
  return { name: entry.name, config, access: previous?.access ?? entry.access,
    selected: previous && priorSelection(previous),
    revision: crypto.randomUUID(), enabled: false, tools: [], checked: null };
}

// Keep an explicit empty list distinct from a server that has never been checked.
function priorSelection(server: Server) {
  return server.selected ?? (server.checked ? approvedTools(server).map(tool => tool.name) : undefined);
}

function permitted(server: Server, name: string) {
  return (server.access?.enabledTools?.includes(name) ?? true) && !server.access?.disabledTools?.includes(name);
}

function approvedTools(server: Server) {
  const names = server.selected;
  return server.tools.filter(tool => permitted(server, tool.name) && (!names || names.includes(tool.name)));
}

export class ServerStore {
  private readonly history = new ActivityLog();
  private readonly pool = new McpPool();
  private entries?: Entry[];
  private gateway = false;
  private lifetime = new AbortController();

  get gatewaySignal() {
    return this.lifetime.signal;
  }

  get gatewayEnabled() {
    if (!this.entries) void this.list;
    return this.gateway;
  }
  private readonly signingIn = new Set<string>();
  private readonly active = new Map<string,AbortController>();
  private get file() {
    return join(getDesktopProtectedProfilePath(profileDirectory()), "mcp.enc");
  }
  private get list() {
    if (!this.entries) {
      const raw: unknown = existsSync(this.file)
        ? JSON.parse(safeStorage.decryptString(readFileSync(this.file))) : [];
      const state = settings.parse(Array.isArray(raw) ? { servers: raw, gatewayEnabled: raw.some(item => item?.enabled === true) } : raw);
      this.entries = state.servers;
      this.gateway = state.gatewayEnabled;
    }
    return this.entries;
  }

  private save(next: Entry[], gatewayEnabled = this.gateway) {
    if (new Set(next.map(s => s.name)).size !== next.length)
      throw new McpProblem("A server with that name already exists. Choose a different name.");
    if (!safeStorage.isEncryptionAvailable() ||
        (process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text"))
      throw new McpProblem("Unlock the system keychain to store MCP settings securely.");
    if (next.length > 24) throw new McpProblem("Remove a server before exceeding the 24-server limit.");
    const checked = stored.parse(next);
    const catalog = checked.filter(s => s.enabled).map(approvedTools);
    if (JSON.stringify(catalog).length > 96000)
      throw new McpProblem("The enabled catalog is too large. Select fewer tools or disable another server.");
    const encrypted = safeStorage.encryptString(JSON.stringify({ servers: checked, gatewayEnabled }));
    prepareDesktopPrivateDirectory(getDesktopProtectedProfilePath(profileDirectory()));
    const temporary = this.file + "." + crypto.randomUUID();
    writeFileSync(temporary, encrypted, { mode: 0o600, flag: "wx" });
    renameSync(temporary, this.file);
    this.entries = checked;
    this.history.retain(checked);
    const changed = this.gateway !== gatewayEnabled;
    if (changed) {
      this.gateway = gatewayEnabled;
      this.lifetime.abort();
      this.lifetime = new AbortController();
    }
    for (const [revision, controller] of this.active)
      if (!checked.some(s => s.revision === revision)) controller.abort();
    this.pool.retain(new Set(changed ? [] : checked.map(s => s.revision)));
  }

  private authorize(revision: string) {
    return async (signal: AbortSignal, force: boolean) => {
      const entry = this.list.find(s => s.revision === revision);
      const current = entry?.grant;
      if (!current || !entry) throw new McpProblem("Sign in before checking this server.");
      if (!force && (current.expires === undefined || current.expires > Date.now() + (current.refresh ? 30000 : 0)))
        return current.access;
      const updated = await refresh(current, signal).catch(() => {
        throw new McpProblem("Could not refresh access. Disconnect and sign in again.");
      });
      signal.throwIfAborted();
      if (!this.list.some(s => s.revision === revision)) throw new McpProblem("Server settings changed.");
      this.save(this.list.map(s => s.revision === revision ? { ...s, grant: updated } : s));
      return updated.access;
    };
  }

  async manage(input: unknown): Promise<McpReply> {
    try {
      const request = command.parse(input);
      if (request.action === "gateway") {
        this.save(this.list, request.enabled);
      } else if (request.action === "add") {
        this.save([...this.list, ...request.entries.map(entry => disabled(entry))]);
      } else if (request.action !== "list") {
        const current = this.list.find(s => s.revision === request.revision);
        if (!current) throw new McpProblem("Settings changed. Reload the list and try again.");
        const replace = (value: Entry) => {
          if (!this.list.some(s => s.revision === current.revision)) throw new McpProblem("Settings changed during the check. Reload the list.");
          this.save(this.list.map(s => s.revision === current.revision ? value : s));
        };
        const revision = crypto.randomUUID();
        switch (request.action) {
          case "access":
            replace({ ...current, revision, access: { ...request.access,
              enabledTools: current.access?.enabledTools, disabledTools: current.access?.disabledTools } });
            break;
          case "cancelSignIn":
            if (this.signingIn.has(current.revision)) this.active.get(current.revision)?.abort();
            break;
          case "disconnect":
          case "signIn": {
            const config = current.config;
            if (config.type !== "http" || !config.oauth) throw new McpProblem("Choose OAuth in Edit server.");
            const options = config.oauth;
            let credentials: Grant | undefined;
            if (request.action === "signIn") {
              credentials = await this.use(current, "signIn", async signal => {
                this.signingIn.add(current.revision);
                try {
                  return await signIn(config.url, options, signal);
                } catch {
                  throw new McpProblem("Sign-in cancelled or unavailable. Check the public HTTPS endpoint, OAuth discovery, client ID and scopes.");
                } finally {
                  this.signingIn.delete(current.revision);
                }
              });
            }
            replace({ ...current, revision, grant: credentials, selected: priorSelection(current), enabled: false, tools: [], checked: null });
            break;
          }
          case "remove": this.save(this.list.filter(s => s !== current)); break;
          case "edit": replace(disabled(request.entry, current)); break;
          case "toggle": {
            if (request.enabled && current.config.type === "http" && current.config.oauth && !current.grant)
              throw new McpProblem("Sign in before enabling.");
            if (request.enabled && !current.checked) throw new McpProblem("Check this connection before enabling.");
            const selected = (request.enabled ? request.selected : undefined)
              ?? current.selected ?? current.tools.map(tool => tool.name);
            const next = { ...current, selected, enabled: request.enabled, revision };
            if (request.enabled && ((current.tools.some(t => permitted(current, t.name)) && !selected.length) || approvedTools(next).length !== selected.length))
              throw new McpProblem("Choose at least one tool from the current catalog.");
            replace(next);
            break;
          }
          case "check": {
            const tools = await this.use(current, "check", signal => this.pool.run(current, "check", signal, this.authorize(current.revision),
              (client, active, redact) => discover(client, active, redact, current.config.catalogTimeoutMs)))
              .catch(error => {
                if (error instanceof McpProblem) throw error;
                throw new McpProblem(current.config.type === "stdio"
                  ? "Could not start or initialize this server. Check the executable, arguments and absolute paths."
                  : "Could not reach this Streamable HTTP server. Check the URL, headers and network access.");
              });
            // A refresh never expands a previous selection to include newly discovered tools.
            const prior = priorSelection(current);
            const selected = tools.filter(t => permitted(current, t.name) && (!prior || prior.includes(t.name))).map(t => t.name);
            // A check may have rotated the refresh token without changing the server revision.
            const latest = this.list.find(s => s.revision === current.revision);
            replace({ ...current, grant: latest?.grant, revision, enabled: false, checked: new Date().toISOString(), tools, selected });
          }
        }
      }
      return { servers: this.list.map(entry => ({
        ...visible(entry), tools: entry.tools.filter(tool => permitted(entry, tool.name)),
        activity: this.history.read(entry.name, this.pool.connected(entry.revision), this.active.has(entry.revision)),
      })), gatewayEnabled: this.gateway, agents: ["native"] };
    } catch (error) {
      return { error: error instanceof McpProblem ? error.message :
        "Could not complete the request. Check the command or endpoint, credentials and system keychain." };
    }
  }

  // The private call channel and the catalog sent to the model share this filter.
  forAgent(scope: LocalMcpScope) {
    return this.gatewayEnabled ? this.enabled(scope) : [];
  }

  private available(scope: PickerRequest["scope"]) {
    return this.list.filter(s => s.enabled && allowsMcp(s.access, scope));
  }

  picker(input: unknown): PickerReply {
    try {
      const { scope, preview } = pickerRequest.parse(input);
      const gatewayEnabled = this.gatewayEnabled;
      const entries = preview || gatewayEnabled ? this.available(scope) : [];
      return {
        installed: this.list.length > 0, gatewayEnabled,
        servers: entries.map(entry => ({
          name: entry.name, revision: entry.revision,
          tools: preview ? [] : approvedTools(entry).map(({ name, description }) => ({ name, description })),
        })),
      };
    } catch {
      return { error: "Unable to load installed servers. Check MCP settings and the system keychain." };
    }
  }

  private enabled(scope: PickerRequest["scope"]) {
    return this.available(scope).map(s => ({
      ...publicServer(s), tools: approvedTools(s), authorize: this.authorize(s.revision),
    }));
  }

  async content(input: unknown): Promise<ContentReply> {
    try {
      const request = contentRequest.parse(input);
      const entry = this.enabled(request.scope).find(s => s.revision === request.revision);
      if (!entry) throw new McpProblem("Enable this server before browsing its content.");
      const owner = JSON.stringify(["preview", request.scope.workspaceId, request.scope.providerId]);
      return await this.use(entry, "preview", parent => this.pool.run(entry, owner, parent, entry.authorize,
        (client, signal, redact) => browseContent(client, signal, redact, request.read, entry.config.catalogTimeoutMs, entry.config.toolTimeoutMs)));
    } catch (error) {
      return { error: error instanceof McpProblem ? error.message :
        "Could not load content. Check the server in Settings and try again." };
    }
  }

  async call(scope: LocalMcpScope, revision: string, input: {
    server: string; tool: string; arguments: Record<string, unknown>;
  }, signal: AbortSignal) {
    const entry = this.forAgent(scope).find(s => s.name === input.server && s.revision === revision);
    if (!entry?.tools.some(t => t.name === input.tool)) return null;
    const owner = JSON.stringify([scope.agentId, scope.workspaceId, scope.providerId]);
    return this.use(entry, "call", revoked => this.pool.run(entry, owner, AbortSignal.any([signal, revoked]),
      entry.authorize, invoke(entry, input.tool, input.arguments)));
  }

  private async use<T>(server: Server, operation: OperationName, run: (signal: AbortSignal) => Promise<T>) {
    if (this.active.has(server.revision)) throw new McpProblem("Server busy. Retry after the current call.");
    const controller = new AbortController();
    this.active.set(server.revision, controller);
    try { return await this.history.record(server.name, operation, controller.signal, run); }
    finally { this.active.delete(server.revision); }
  }

  close() {
    this.lifetime.abort();
    for (const controller of this.active.values()) controller.abort();
    this.pool.retain(new Set());
  }
}
