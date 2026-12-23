import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildNativeSetupPackage } from "./build-native-setup-package.mjs";

if (process.platform !== "darwin" || !["arm64", "x64"].includes(process.arch)) {
  throw new Error("Build Native setup on a supported Mac.");
}

const desktop = fileURLToPath(new URL("../", import.meta.url));
const env = {
  ...process.env,
  LEGIONCODE_DESKTOP_HOSTED_TARGET: "development",
  CSC_IDENTITY_AUTO_DISCOVERY: "false",
};
function pnpm(...args) {
  const result = spawnSync("pnpm", args, { cwd: desktop, env, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

pnpm("-w", "exec", "turbo", "run", "build", "--filter=@legioncode/execution-engine");
pnpm("build");
// A developer may already have an archive or another candidate here. Never
// reuse a previous app, and never install or authorize it from the build.
const release = join(desktop, "release");
await mkdir(release, { recursive: true });
const output = await mkdtemp(join(release, "native-development-"));
pnpm("exec", "electron-builder", "--config", "electron-builder.config.ts",
  "--mac", "--dir", "--publish", "never", `--config.directories.output=${output}`);
const receipt = await buildNativeSetupPackage(
  join(output, process.arch === "arm64" ? "mac-arm64" : "mac", "LegionCode Desktop.app"),
  join(output, `LegionCode-Native-Setup-Development-${process.arch}.pkg`),
);
await writeFile(join(output, "native-setup.json"), JSON.stringify(receipt, null, 2) + "\n", { flag: "wx" });
console.info("Unsigned development package (installation and verification still required)");
console.info(receipt.packagePath);
console.info("SHA-256", receipt.sha256);
console.info("On a clean Mac, install this PKG, launch the installed app and choose File → Set Up Local Execution…");
