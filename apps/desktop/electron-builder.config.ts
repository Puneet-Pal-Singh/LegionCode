import { Arch, type Configuration } from "electron-builder";
import { access, chmod } from "node:fs/promises";
import { join } from "node:path";
import {
  buildNativeFileHelper,
  minimumMacOSVersion,
  nativeHelperSources,
  inspectNativeFileHelper,
  verifyPackagedMacOSMinimum,
  verifyBundledFileHelper,
  verifyBundledHostBroker,
} from "./scripts/build-file-helper.mjs";

import { verifyBundledProcessHelper } from "./scripts/verify-process-helper.mjs";
import { sealUnsignedMacApp } from "./scripts/unsigned-mac-app.mjs";

const config: Configuration = {
  appId: "dev.legioncode.desktop",
  productName: "LegionCode Desktop",
  protocols: [{ name: "Open LegionCode", schemes: ["legioncode"] }],
  asar: true,
  beforePack: async (context) => {
    try {
      for (const { name, sourcePath } of nativeHelperSources) {
        const diagnostics = await buildNativeFileHelper(
          sourcePath,
          context.electronPlatformName,
          Arch[context.arch],
          name,
        );
        console.info(
          JSON.stringify({ helper: name, stage: "compiled", ...diagnostics }),
        );
      }
    } catch {
      throw new Error("Native helper compilation failed");
    }
  },
  extraResources: [
    ...nativeHelperSources.map(({ name }) => ({
      from: `native-bin/${name}`,
      to: `native/${name}`,
    })),
    { from: "../web/public/licenses/inter-OFL.txt", to: "licenses/inter-OFL.txt" },
  ],
  afterPack: async (context) => {
    const helperPath = join(
      context.appOutDir,
      `${context.packager.appInfo.productFilename}.app`,
      "Contents",
      "Resources",
      "native",
      "legioncode-fs-helper",
    );
    try {
      await verifyPackagedMacOSMinimum(
        join(
          context.appOutDir,
          `${context.packager.appInfo.productFilename}.app`,
          "Contents",
          "Info.plist",
        ),
      );
      const diagnostics = await verifyBundledFileHelper(
        helperPath,
        context.electronPlatformName,
        Arch[context.arch],
      );
      console.info(
        JSON.stringify({
          helper: "legioncode-fs-helper",
          stage: "bundled-before-signing",
          ...diagnostics,
        }),
      );
      const processDiagnostics = await verifyBundledProcessHelper(
        join(
          context.appOutDir,
          `${context.packager.appInfo.productFilename}.app`,
          "Contents",
          "Resources",
          "native",
          "legioncode-process-helper",
        ),
        context.electronPlatformName,
        Arch[context.arch],
      );
      console.info(
        JSON.stringify({
          helper: "legioncode-process-helper",
          stage: "bundled-before-signing",
          ...processDiagnostics,
        }),
      );
      if (context.electronPlatformName === "darwin") {
        const ptyRoot = join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`,
          "Contents", "Resources", "app.asar.unpacked", "node_modules", "node-pty");
        const builtPtyHelper = join(ptyRoot, "build", "Release", "spawn-helper");
        const ptyHelper = await access(builtPtyHelper).then(() => builtPtyHelper,
          () => join(ptyRoot, "prebuilds", `darwin-${Arch[context.arch]}`, "spawn-helper"));
        await chmod(ptyHelper, 0o755);
        const brokerDiagnostics = await verifyBundledHostBroker(
          join(
            context.appOutDir,
            `${context.packager.appInfo.productFilename}.app`,
            "Contents", "Resources", "native", "legioncode-host-broker",
          ),
          context.electronPlatformName,
          Arch[context.arch],
        );
        console.info(JSON.stringify({
          helper: "legioncode-host-broker",
          stage: "bundled-link-inspected-before-signing",
          ...brokerDiagnostics,
        }));
        await inspectNativeFileHelper(join(
          context.appOutDir,
          `${context.packager.appInfo.productFilename}.app`,
          "Contents", "Resources", "native", "legioncode-native-installer",
        ), context.electronPlatformName, Arch[context.arch]);
        // The pinned builder skips PR signing. Seal this owned app before it
        // creates archives, using the same no-certificate policy as the PKG.
        if (context.packager.config.electronFuses != null)
          throw new Error("Unsigned archive sealing must follow any Electron fuse changes");
        await sealUnsignedMacApp(
          join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`),
          { unknownClosure: false }, context.electronPlatformName, Arch[context.arch],
        );
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Unknown verifier failure";
      throw new Error(`Packaged native helper verification failed: ${detail}`, { cause: error });
    }
  },
  npmRebuild: true,
  asarUnpack: [
    "**/node_modules/better-sqlite3/**",
    "**/node_modules/node-pty/**",
    "**/node_modules/@openai/codex/vendor/**",
    "**/node_modules/@opencode/cli-darwin-arm64/bin/**",
    "**/node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude",
  ],
  directories: {
    output: "release",
  },
  files: [
    "out/**/*",
    "!out/node_modules/**/*",
    "package.json",
    // Vite ships the renderer and its lazy chunks in out/renderer. Builder
    // also walks production dependencies, including unused icon sets.
    "!**/node_modules/{react-icons,lucide-react,react,react-dom,react-syntax-highlighter,shiki}/**/*",
    "!**/node_modules/{@pierre,@shikijs,@xterm}/*/**/*",
    "!**/node_modules/{framer-motion,motion-dom,motion-utils,tailwind-merge}/**/*",
    "!**/node_modules/{prismjs,highlight.js,refractor,oniguruma-to-es,oniguruma-parser}/**/*",
    // Linked workspace logs can change size while ASAR offsets are being computed.
    "!**/node_modules/**/.turbo/**/*",
    // Declaration files are consumed at type-check time only.
    "!**/node_modules/**/*.d.{ts,mts,cts}",
    // Keep native binaries and loaders. Compilation sources are build inputs.
    "!**/node_modules/{better-sqlite3,node-pty}/{deps,src}/**/*",
  ],
  mac: {
    identity: null,
    icon: "resources/icon.icns",
    minimumSystemVersion: minimumMacOSVersion,
    category: "public.app-category.developer-tools",
    target: ["dmg", "zip"],
  },
  artifactName: "${productName}-${version}-${arch}.${ext}",
};

export default config;
