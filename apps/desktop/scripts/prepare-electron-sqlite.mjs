import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("../out/node_modules/", import.meta.url));

function prepare() {
  // Stage the platform's Node-API binding from the verified workspace package.
  // A previous Electron build may have left an ABI-specific copy in out/.
  const source = dirname(require.resolve("better-sqlite3/package.json"));
  const destination = join(root, "better-sqlite3");
  const binary = `prebuilds/${process.platform}-${process.arch}.node`;
  mkdirSync(root, { recursive: true });
  const staging = mkdtempSync(join(root, ".electron-sqlite-"));
  try {
    copyFileSync(join(source, "package.json"), join(staging, "package.json"));
    cpSync(join(source, "lib"), join(staging, "lib"), { recursive: true });
    mkdirSync(join(staging, "prebuilds"));
    copyFileSync(join(source, binary), join(staging, binary));
    execFileSync(require("electron"), [
      "-e", "const Database = require(process.argv[1]); new Database(':memory:').close()", staging,
    ], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, stdio: "inherit", timeout: 30_000,
    });
    rmSync(destination, { recursive: true, force: true });
    renameSync(staging, destination);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

if (!process.argv.includes("--build") || process.env.LEGIONCODE_DESKTOP_HOSTED_TARGET === "development") prepare();
