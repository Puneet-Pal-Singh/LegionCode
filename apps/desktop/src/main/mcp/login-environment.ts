import { execFile } from "node:child_process";
import { homedir, userInfo } from "node:os";
import { promisify } from "node:util";
import { getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { variable, type Configuration } from "../../shared/mcp";

// Launch only the user's login shell, from home, with the SDK's limited env.
// Never interpret command text, paths, values or fallbacks as shell syntax.
export async function loginVariables(config: Configuration, signal: AbortSignal) {
  const values = new Map<string, string>();
  if (!config.loginEnv) return values;
  const shell = userInfo().shell;
  if (!shell || !/^\/(?:usr\/local\/|opt\/homebrew\/|usr\/)?bin\/(?:bash|zsh|sh)$/.test(shell))
    throw new Error("Unsupported login shell");
  const names = new Set(["PATH"]);
  const templates = config.type === "stdio"
    ? [config.command, config.cwd ?? "", ...config.args, ...Object.values(config.env)]
    : [config.url, ...Object.values(config.headers)];
  for (const text of templates) {
    for (const match of text.matchAll(variable)) {
      const name = match[1] ?? match[3];
      if (name && /^[A-Za-z_]\w*$/.test(name)) names.add(name);
    }
  }
  // Emit only referenced names, separated from any profile banner by NUL.
  const read = [...names].map(name => '"${' + name + '-}"').join(" ");
  const { stdout } = await promisify(execFile)(shell, ["-lc", "printf '\\0%s' " + read], {
    signal, cwd: homedir(), env: getDefaultEnvironment(), timeout: 5000,
    maxBuffer: 256 * 1024, killSignal: "SIGKILL", encoding: "utf8",
  });
  const fields = stdout.split("\0").slice(1);
  if (fields.length !== names.size) throw new Error("Invalid login environment");
  let i = 0;
  for (const name of names) {
    const field = fields[i++];
    if (field) values.set(name, field);
  }
  return values;
}
