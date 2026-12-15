import { profileDirectory } from "../account-profile";
import { safeStorage } from "electron";
import { readFileSync, renameSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { getDesktopProtectedProfilePath, prepareDesktopPrivateDirectory } from "../desktop-private-profile";
import { command, servers, variable, type Configuration, type Draft, type McpReply, type Server } from "../../shared/mcp";
import { discover, McpProblem, withServer } from "./connection";

const hidden = "••••••••";

function mapConfig(config: Configuration, map: (value: string, key: string) => string): Configuration {
  const entries = (values: Record<string,string>) =>
    Object.fromEntries(Object.entries(values).map(([k,v]) => [k, map(v,k)]));
  if (config.type === "http") return { ...config, url: map(config.url, ":url"), headers: entries(config.headers) };
  return { ...config, args: config.args.map((arg,i) => map(arg, ":" + i)), env: entries(config.env) };
}

function visible(entry: Server): Server {
  const config = mapConfig(entry.config, (value, key) => {
    if (value.includes(":-")) return hidden;
    if (!value || !value.replace(variable, "").replace(/^Bearer $/i, "")) return value;
    if (key === ":url" && !/[?#@]/.test(value)) return value;
    return hidden;
  });
  return { ...entry, config };
}

function disabled(entry: Draft, previous?: Server): Server {
  const saved = new Map<string,string>();
  const prior = previous?.config;
  const next = entry.config;
  // A masked field is a reference to a value at this specific destination.
  // Never let an edit forward stored headers or environment to a new target.
  if (prior && (
    (prior.type === "http" && next.type === "http" && (next.url === hidden || next.url === prior.url)) ||
    (prior.type === "stdio" && next.type === "stdio" && next.command === prior.command &&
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
  return { name: entry.name, config, revision: crypto.randomUUID(), enabled: false, tools: [], checked: null };
}

function approvedTools(server: Server) {
  const names = server.selected;
  return names ? server.tools.filter(tool => names.includes(tool.name)) : server.tools;
}

export class ServerStore {
  private entries?: Server[];
  private readonly active = new Map<string,AbortController>();
  private get file() {
    return join(getDesktopProtectedProfilePath(profileDirectory()), "mcp.enc");
  }
  private get list() {
    if (!this.entries) {
      this.entries = existsSync(this.file)
        ? servers.parse(JSON.parse(safeStorage.decryptString(readFileSync(this.file)))) : [];
    }
    return this.entries;
  }

  private save(next: Server[]) {
    if (new Set(next.map(s => s.name)).size !== next.length)
      throw new McpProblem("A server with that name already exists. Choose a different name.");
    if (!safeStorage.isEncryptionAvailable() ||
        (process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text"))
      throw new McpProblem("Unlock the system keychain to store MCP settings securely.");
    if (next.length > 24) throw new McpProblem("Remove a server before exceeding the 24-server limit.");
    const checked = servers.parse(next);
    const catalog = checked.filter(s => s.enabled).map(approvedTools);
    if (JSON.stringify(catalog).length > 96000)
      throw new McpProblem("The enabled catalog is too large. Select fewer tools or disable another server.");
    const encrypted = safeStorage.encryptString(JSON.stringify(checked));
    prepareDesktopPrivateDirectory(getDesktopProtectedProfilePath(profileDirectory()));
    const temporary = this.file + "." + crypto.randomUUID();
    writeFileSync(temporary, encrypted, { mode: 0o600, flag: "wx" });
    renameSync(temporary, this.file);
    this.entries = checked;
    for (const [revision, controller] of this.active)
      if (!checked.some(s => s.revision === revision)) controller.abort();
  }

  async manage(input: unknown): Promise<McpReply> {
    try {
      const request = command.parse(input);
      if (request.action === "add") {
        this.save([...this.list, ...request.entries.map(entry => disabled(entry))]);
      } else if (request.action !== "list") {
        const current = this.list.find(s => s.revision === request.revision);
        if (!current) throw new McpProblem("Settings changed. Reload the list and try again.");
        const replace = (value: Server) => {
          if (!this.list.includes(current)) throw new McpProblem("Settings changed during the check. Reload the list.");
          this.save(this.list.map(s => s === current ? value : s));
        };
        const revision = crypto.randomUUID();
        switch (request.action) {
          case "remove": this.save(this.list.filter(s => s !== current)); break;
          case "edit": replace(disabled(request.entry, current)); break;
          case "toggle": {
            if (request.enabled && !current.tools.length) throw new McpProblem("Check this connection before enabling.");
            const selected = (request.enabled ? request.selected : undefined)
              ?? current.selected ?? current.tools.map(tool => tool.name);
            const next = { ...current, selected, enabled: request.enabled, revision };
            if (request.enabled && (!selected.length || approvedTools(next).length !== selected.length))
              throw new McpProblem("Choose at least one tool from the current catalog.");
            replace(next);
            break;
          }
          case "check": {
            const tools = await this.use(current, signal => withServer(current.config, signal, discover))
              .catch(error => {
                if (error instanceof McpProblem) throw error;
                throw new McpProblem(current.config.type === "stdio"
                  ? "Could not start or initialize this server. Check the executable, arguments and absolute paths."
                  : "Could not reach this Streamable HTTP server. Check the URL, headers and network access.");
              });
            // A refresh never expands a previous selection to include newly discovered tools.
            const prior = current.selected ?? (current.checked ? current.tools.map(t => t.name) : undefined);
            const selected = tools.filter(t => !prior || prior.includes(t.name)).map(t => t.name);
            replace({ ...current, revision, enabled: false, checked: new Date().toISOString(), tools, selected });
          }
        }
      }
      return { servers: this.list.map(visible) };
    } catch (error) {
      return { error: error instanceof McpProblem ? error.message :
        "Could not complete the request. Check the command or endpoint, credentials and system keychain." };
    }
  }

  // The private call channel and the catalog sent to the model share this filter.
  enabled() {
    return this.list.filter(s => s.enabled).map(s => ({ ...s, tools: approvedTools(s) }));
  }

  async use<T>(server: Server, run: (signal: AbortSignal) => Promise<T>) {
    if (this.active.has(server.revision)) throw new McpProblem("Server busy. Retry after the current call.");
    const controller = new AbortController();
    this.active.set(server.revision, controller);
    try { return await run(controller.signal); }
    finally { this.active.delete(server.revision); }
  }

  close() { for (const controller of this.active.values()) controller.abort(); }
}
