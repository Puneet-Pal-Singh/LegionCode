import {
  existsSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  symlinkSync,
} from "node:fs";
import { join, relative, isAbsolute, dirname, sep } from "node:path";

/** Catalog probes run in stdio mode; transport, login and daemon subcommands belong to the host. */
export function discoveryArguments(value: string): string[] {
  const args = value.trim().split(/\s+/).filter(Boolean);
  for (let i = 0; i < args.length; i++) {
    if (
      args[i] === "--strict-config" ||
      args[i] === "--analytics-default-enabled"
    )
      continue;
    if (
      (args[i] === "--enable" || args[i] === "--disable") &&
      /^[\w-]+$/.test(args[i + 1] ?? "")
    ) {
      i++;
      continue;
    }
    if (
      (args[i] === "-c" || args[i] === "--config") &&
      /^(?:model|model_reasoning_effort|model_verbosity)=[\w.-]+$/.test(
        args[i + 1] ?? "",
      )
    ) {
      i++;
      continue;
    }
    throw new Error(
      "Use --strict-config, --enable/--disable FEATURE, or -c model=MODEL.",
    );
  }
  return args;
}

/** Never copy credentials or replace existing files in an account-specific home. */
export function prepareShadowHome(shared: string, shadow: string) {
  const sharedRoot = realpathSync(shared);
  const current = lstatSync(shadow, { throwIfNoEntry: false });
  if (
    current &&
    (!current.isDirectory() ||
      current.uid !== process.getuid?.() ||
      (current.mode & 0o077) !== 0)
  )
    throw new Error("Choose a private directory owned by your account.");
  let ancestor = shadow;
  while (!existsSync(ancestor)) ancestor = dirname(ancestor);
  const shadowRoot = join(realpathSync(ancestor), relative(ancestor, shadow));
  const inside = (parent: string, child: string) => {
    const path = relative(parent, child);
    return path !== ".." && !path.startsWith(".." + sep) && !isAbsolute(path);
  };
  if (inside(sharedRoot, shadowRoot) || inside(shadowRoot, sharedRoot)) {
    throw new Error("Choose a shadow home outside the shared Codex home.");
  }
  mkdirSync(shadowRoot, { recursive: true, mode: 0o700 });
  for (const name of ["auth.json", "auth.lock"]) {
    const item = lstatSync(join(shadowRoot, name), { throwIfNoEntry: false });
    if (item && (!item.isFile() || item.nlink !== 1))
      throw new Error("Shadow credentials must be private files.");
  }
  const links = ["config.toml", "sessions", "archived_sessions", "skills"]
    .map((name) => [join(sharedRoot, name), join(shadowRoot, name)] as const)
    .filter(([source]) => existsSync(source));
  for (const [source, dest] of links) {
    const entry = lstatSync(dest, { throwIfNoEntry: false });
    if (
      entry &&
      (!entry.isSymbolicLink() || realpathSync(dest) !== realpathSync(source))
    )
      throw new Error(
        "The shadow directory already has its own configuration or session data.",
      );
  }
  for (const [source, dest] of links)
    if (!lstatSync(dest, { throwIfNoEntry: false })) symlinkSync(source, dest);
}
