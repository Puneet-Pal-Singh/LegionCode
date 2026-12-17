import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Electron and Node resolve the same pnpm store. Rebuilding that shared
// binding in place breaks the other runtime. Packaged apps use npmRebuild.
const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("../out/node_modules/", import.meta.url));
const electron = require("electron");
const target = require("electron/package.json").version;
const sqlite = require.resolve("better-sqlite3/package.json");
const fromSqlite = createRequire(sqlite);

function loads(directory) {
  try {
    execFileSync(electron, ["-e", "const Database = require(process.argv[1]); new Database(':memory:').close()", directory], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, stdio: "ignore", timeout: 30_000,
    });
    return true;
  } catch {
    return false;
  }
}

function prepare() {
  const destination = join(root, "better-sqlite3");
  const version = require(sqlite).version;
  try {
    if (require(join(destination, "package.json")).version === version && loads(destination)) return;
  } catch { /* First development build. */ }
  mkdirSync(root, { recursive: true });
  const staging = mkdtempSync(join(root, ".electron-sqlite-"));
  try {
    copyFileSync(sqlite, join(staging, "package.json"));
    cpSync(join(dirname(sqlite), "lib"), join(staging, "lib"), { recursive: true });
    // Resolve the loader's JS dependencies from the lockfile installation.
    const loader = fromSqlite.resolve("bindings/package.json");
    for (const manifest of [loader, createRequire(loader).resolve("file-uri-to-path/package.json")]) {
      const { name, main } = require(manifest);
      const location = join(staging, "node_modules", name);
      mkdirSync(location, { recursive: true });
      copyFileSync(manifest, join(location, "package.json"));
      copyFileSync(join(dirname(manifest), main), join(location, main));
    }
    execFileSync(process.execPath, [fromSqlite.resolve("prebuild-install/bin.js"), "--runtime", "electron", "--target", target], {
      cwd: staging, stdio: "inherit", timeout: 120_000,
    });
    if (!loads(staging)) throw new Error("Cannot load SQLite for Electron " + target);
    rmSync(destination, { recursive: true, force: true });
    renameSync(staging, destination);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

if (!process.argv.includes("--build") || process.env.LEGIONCODE_DESKTOP_HOSTED_TARGET === "development") prepare();
