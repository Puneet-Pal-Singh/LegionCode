import { access, lstat, realpath } from "node:fs/promises";
import { constants } from "node:fs";
import { dirname, isAbsolute, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

export interface LocalScope {
  readonly harness: "codex" | "opencode" | "claude";
  readonly workspaceRoot: string;
  readonly instanceDirectory: string;
  readonly journalDirectory: string;
  readonly executable?: string;
  readonly writable: boolean;
  readonly publicZen?: boolean;
  readonly claudeResumeId?: string;
}

type Environment = Readonly<Record<string, string>>;
export type RequireLaunch = (condition: unknown) => asserts condition;

export interface LaunchDependencies {
  requireLaunch: RequireLaunch;
  HarnessHostError: new (
    code: "invalid_launch" | "unsupported_platform",
  ) => Error;
  resolveInstanceDirectory(root: string, directory: string): Promise<string>;
  pinHarnessExecutable(
    path: string,
    pin: { size: number; sha256: string },
    signal: AbortSignal,
  ): Promise<{ path: string; assertCurrent(): Promise<void> }>;
  codexPin: { binarySize: number; binarySha256: string };
  openCodeArguments: readonly string[];
  openCodeServerEnvironment(paths: Environment, password: string): Environment;
  selectedClaudeEnvironment(input: {
    inherited: Environment;
    configDirectory: string;
    credential: { kind: "api-key"; apiKey: string };
  }): Environment;
}

export const sandbox = "/usr/bin/sandbox-exec";

export async function bindScope(input: LocalScope, deps: LaunchDependencies) {
  if (
    process.platform !== "darwin" ||
    process.arch !== "arm64" ||
    !process.getuid?.()
  )
    throw new deps.HarnessHostError("unsupported_platform");
  deps.requireLaunch(
    ["codex", "opencode", "claude"].includes(input.harness) &&
      typeof input.writable === "boolean" &&
      (!input.writable || input.harness === "codex"),
  );
  await access(sandbox, constants.X_OK);
  const workspaceRoot = await realpath(input.workspaceRoot);
  deps.requireLaunch(isAbsolute(input.workspaceRoot) && workspaceRoot !== "/");
  const instanceDirectory = await deps.resolveInstanceDirectory(
    workspaceRoot,
    input.instanceDirectory,
  );
  const journalDirectory = await deps.resolveInstanceDirectory(
    workspaceRoot,
    input.journalDirectory,
  );
  await deps.resolveInstanceDirectory(instanceDirectory, journalDirectory);
  const roots = [workspaceRoot, instanceDirectory, journalDirectory];
  const identities = await Promise.all(
    roots.map(async (root) => {
      const info = await lstat(root, { bigint: true });
      deps.requireLaunch(
        info.isDirectory() &&
          (root === workspaceRoot ||
            (Number(info.uid) === process.getuid?.() && !(info.mode & 0o077n))),
      );
      return async () => {
        const current = await lstat(root, { bigint: true });
        deps.requireLaunch(
          (await realpath(root)) === root &&
            current.dev === info.dev &&
            current.ino === info.ino &&
            current.mode === info.mode &&
            current.uid === info.uid,
        );
      };
    }),
  );
  const executable =
    input.executable && isAbsolute(input.executable)
      ? await realpath(input.executable)
      : undefined;
  deps.requireLaunch(
    executable ||
      (input.harness === "claude" && input.executable === undefined),
  );
  return {
    ...input,
    workspaceRoot,
    instanceDirectory,
    journalDirectory,
    executable,
    async check() {
      for (const verify of identities) await verify();
    },
  };
}

export async function pinLaunch(
  scope: LocalScope,
  path: string,
  deps: LaunchDependencies,
) {
  deps.requireLaunch(
    isAbsolute(path) && (!scope.executable || path === scope.executable),
  );
  const codex = deps.codexPin;
  // OpenCode 2.2.5 bare Mach-O and Claude Agent SDK 0.3.318 manifest (2.1.318).
  const pin =
    scope.harness === "codex"
      ? { size: codex.binarySize, sha256: codex.binarySha256 }
      : scope.harness === "opencode"
        ? {
            size: 226703008,
            sha256:
              "abe4d88594bffb12b364375b8a6732d2d1f7a977195ed1a35c5c76f8e89c9e0e",
          }
        : {
            size: 319598464,
            sha256:
              "677a2ea7bf576cedd20e191d973914ed8a41796f53a63b1923381ddc4d5b5e7d",
          };
  const binary = await deps.pinHarnessExecutable(
    path,
    pin,
    new AbortController().signal,
  );
  for (const root of [
    scope.workspaceRoot,
    scope.instanceDirectory,
    scope.journalDirectory,
  ])
    deps.requireLaunch(!binary.path.startsWith(root + sep));
  return binary;
}

const codexArgs = [
  "app-server",
  "-c",
  'model_provider="openai"',
  "-c",
  'openai_base_url="https://api.openai.com/v1"',
  "-c",
  'cli_auth_credentials_store="ephemeral"',
  "-c",
  'forced_login_method="api"',
];

function checkClaudeArgs(
  args: readonly string[],
  requireLaunch: RequireLaunch,
  resumeId?: string,
) {
  const [model, session, settings] = [args[5], args.at(-3), args.at(-1)];
  const resume = resumeId !== undefined;
  requireLaunch(
    model &&
      /^--model=[a-zA-Z0-9._:[\]-]+$/.test(model) &&
      (resume ? z.string().uuid().safeParse(resumeId).success :
        session && /^--session-id=[a-f0-9-]{36}$/i.test(session)) &&
      settings &&
      isDeepStrictEqual(args, [
        "--output-format",
        "stream-json",
        "--verbose",
        "--input-format",
        "stream-json",
        model,
        "--permission-prompt-tool=stdio",
        ...(resume ? [`--resume=${resumeId}`] : []),
        "--setting-sources=",
        "--strict-mcp-config",
        "--permission-mode=default",
        "--include-partial-messages",
        ...(resume ? [] : [session]),
        "--settings",
        settings,
      ]),
  );
  const parsed = z
    .object({
      permissions: z
        .object({
          defaultMode: z.literal("default"),
          disableBypassPermissionsMode: z.literal("disable"),
          blockReadsOutsideWorkingDirectories: z.literal(true),
          blockWritesOutsideWorkingDirectories: z.literal(true),
          deny: z.array(z.string()),
        })
        .strict(),
      sandbox: z
        .object({
          enabled: z.literal(true),
          failIfUnavailable: z.literal(true),
          allowUnsandboxedCommands: z.literal(false),
          autoAllowBashIfSandboxed: z.literal(false),
          enableWeakerNestedSandbox: z.literal(false),
          enableWeakerNetworkIsolation: z.literal(false),
          allowNestedUserNamespaces: z.literal(false),
          allowAppleEvents: z.literal(false),
          excludedCommands: z.tuple([]),
          network: z.object({
            strictAllowlist: z.literal(true),
            allowedDomains: z.tuple([]),
          }),
          filesystem: z.object({ disabled: z.literal(false) }),
          credentials: z.object({}),
        })
        .strict(),
    })
    .strict()
    .safeParse(JSON.parse(settings));
  requireLaunch(parsed.success);
}

export async function launchEnvironment(
  scope: LocalScope,
  request: { args: readonly string[]; env: Environment },
  probe: boolean,
  deps: LaunchDependencies,
) {
  const { args, env } = request;
  const home = scope.instanceDirectory;
  const base = {
    HOME: home,
    TMPDIR: home,
    // OpenCode probes Git during catalog lookup. Let it detect that Git is
    // absent instead of failing on the sandbox's mandatory fork denial.
    PATH: scope.harness === "opencode" ? "/var/empty" : "/usr/bin:/bin",
    LANG: "en_US.UTF-8",
  };
  const privatePath = async (path?: string) => {
    deps.requireLaunch(
      path && path.startsWith(home + sep) && (await realpath(path)) === path,
    );
    return path;
  };
  if (scope.harness === "codex") {
    deps.requireLaunch(
      env.CODEX_HOME === home && isDeepStrictEqual(args, codexArgs),
    );
    return { ...base, CODEX_HOME: home };
  }
  if (scope.harness === "claude") {
    checkClaudeArgs(args, deps.requireLaunch, scope.claudeResumeId);
    return {
      ...base,
      CLAUDE_CODE_TMPDIR: home,
      ...deps.selectedClaudeEnvironment({
        inherited: base,
        configDirectory: await privatePath(env.CLAUDE_CONFIG_DIR),
        credential: { kind: "api-key", apiKey: env.ANTHROPIC_API_KEY ?? "" },
      }),
    };
  }
  deps.requireLaunch(
    isDeepStrictEqual(args, probe ? ["--version"] : deps.openCodeArguments),
  );
  const paths: Record<string, string> = {};
  for (const name of [
    "XDG_CONFIG_HOME",
    "XDG_CACHE_HOME",
    "XDG_STATE_HOME",
    "XDG_DATA_HOME",
  ])
    paths[name] = await privatePath(env[name]);
  if (env.OPENCODE_CONFIG_DIR)
    paths.OPENCODE_CONFIG_DIR = await privatePath(env.OPENCODE_CONFIG_DIR);
  if (probe) return { ...base, ...paths };
  const selected = deps.openCodeServerEnvironment(
    paths,
    env.OPENCODE_PASSWORD ?? "",
  );
  deps.requireLaunch(
    Object.entries(selected).every(([key, value]) => env[key] === value),
  );
  return { ...base, ...selected };
}

// sandbox-exec parameters keep all filesystem input out of Scheme source.
export function sandboxArguments(
  scope: LocalScope,
  executable: string,
  requireLaunch: RequireLaunch,
  port?: number,
) {
  const restricted = [
    "[.]git",
    "[.]codex",
    "[.]claude",
    "[.]opencode",
    "[.]mcp[.]json",
    "opencode[.]jsonc?",
    "config[.]toml",
    "plugins",
    "[.]env([.][^/]*)?",
    "[.]claude-plugin",
    "settings[.]json",
    "settings[.]local[.]json",
  ]
    .join("|")
    .replace(/[a-z]/g, (letter) => "[" + letter + letter.toUpperCase() + "]");
  // dyld resolves the system shared cache before vendor code can run.
  // realpath needs metadata on parents, without permission to list their contents.
  const ancestors = new Set<string>(["/", "/private", "/tmp", "/etc", "/var", "/usr", "/usr/bin"]);
  for (const path of [scope.workspaceRoot, scope.instanceDirectory, executable]) {
    requireLaunch(isAbsolute(path));
    for (let parent = dirname(path); parent !== "/"; parent = dirname(parent))
      ancestors.add(parent);
  }
  const metadata = [...ancestors].map((path, index) => ({ name: "PARENT_" + index, path }));
  const rules = [
    "(version 1)",
    "(deny default)",
    '(import "dyld-support.sb")',
    ...metadata.map(({ name }) => '(allow file-read-metadata (literal (param "' + name + '")))'),
    "(deny process-fork)",
    '(allow process-exec (literal (param "BIN")))',
    '(allow file-read* file-map-executable (literal (param "BIN")) (subpath "/usr/lib") (subpath "/System/Library"))',
    '(allow file-read* (subpath "/usr/share") (subpath "/private/etc/ssl") (literal "/dev/random") (literal "/dev/urandom"))',
    '(allow file-read* file-write-data (literal "/dev/null"))',
    "(allow sysctl-read)",
    "(allow signal (target self))",
    '(allow file-read* (subpath (param "WORK")) (subpath (param "STATE")))',
    '(allow file-write* (subpath (param "STATE")))',
    ...(scope.writable
      ? [
          '(allow file-write-data file-write-create file-write-unlink file-write-mode (subpath (param "WORK")))',
        ]
      : []),
    '(deny file-write-unlink (literal (param "WORK")) (literal (param "STATE")))',
    '(deny file-read* file-write* (regex #"/(' + restricted + ')(/|$)"))',
  ];
  if (scope.harness === "codex") {
    // Codex checks managed preferences before opening a thread. Allow its
    // preference domain and the two notification counters for this user.
    const uid = process.getuid?.();
    requireLaunch(uid !== undefined && Number.isSafeInteger(uid) && uid >= 0);
    rules.push(
      '(allow mach-lookup (global-name "com.apple.cfprefsd.agent") (global-name "com.apple.cfprefsd.daemon"))',
      '(allow user-preference-read (preference-domain "com.openai.codex"))',
      '(allow ipc-posix-shm-read-data (ipc-posix-name "apple.cfprefs.daemonv1") (ipc-posix-name "apple.cfprefs.' + uid + 'v1"))',
    );
  }
  if (port !== undefined) {
    requireLaunch(Number.isInteger(port) && port > 1023 && port <= 65535);
    rules.push(
      '(allow network-outbound (remote tcp "localhost:' + port + '"))',
    );
    if (scope.harness === "opencode")
      rules.push(
        '(allow network-bind network-inbound (local tcp "localhost:*"))',
      );
  }
  return [
    "-D",
    "BIN=" + executable,
    ...metadata.flatMap(({ name, path }) => ["-D", name + "=" + path]),
    "-D",
    "WORK=" + scope.workspaceRoot,
    "-D",
    "STATE=" + scope.instanceDirectory,
    "-p",
    rules.join("\n"),
    executable,
  ];
}
