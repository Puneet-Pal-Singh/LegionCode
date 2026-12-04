import { randomBytes } from "node:crypto";

const privateDirectories = [
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "XDG_STATE_HOME",
  "XDG_DATA_HOME",
  "OPENCODE_CONFIG_DIR",
];

const serverSettings = Object.freeze({
  OPENCODE_CLIENT: "legioncode",
  OPENCODE_DB: ":memory:",
  OPENCODE_DISABLE_AUTOUPDATE: "1",
  OPENCODE_DISABLE_PROJECT_CONFIG: "1",
  OPENCODE_DISABLE_CLAUDE_CODE: "1",
  OPENCODE_DISABLE_MODELS_FETCH: "1",
});

const probeEnvironment = new Set([
  "HOME",
  "PATH",
  "LANG",
  "LC_ALL",
  "TZ",
  "TMPDIR",
  "TMP",
  "TEMP",
  ...privateDirectories,
]);

const serverEnvironment = new Set([
  ...probeEnvironment,
  ...Object.keys(serverSettings),
  "OPENCODE_PASSWORD",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "NODE_EXTRA_CA_CERTS",
]);

/** A transport password is independent of the selected provider credential. Never serialize it. */
export function createOpenCodeServerPassword(): string {
  return randomBytes(32).toString("base64url");
}

/** Only private paths and transport authentication enter the server overlay. */
export function openCodeServerEnvironment(
  isolated: Readonly<Record<string, string>>,
  password: string,
): Readonly<Record<string, string>> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(password))
    throw new Error("Invalid OpenCode transport credential.");
  return Object.freeze({
    ...Object.fromEntries(
      Object.entries(isolated).filter(([name]) =>
        privateDirectories.includes(name),
      ),
    ),
    ...serverSettings,
    OPENCODE_PASSWORD: password,
  });
}

export function assertOpenCodeProcessSettings(
  environment: Readonly<Record<string, string>>,
): void {
  if (
    Object.entries(serverSettings).some(
      ([name, value]) => environment[name] !== value,
    )
  )
    throw new Error("OpenCode private server settings unavailable");
}

export function omitOpenCodeProcessEnvironment(
  environment: Readonly<Record<string, string>>,
  probe: boolean,
): string[] {
  const allowed = probe ? probeEnvironment : serverEnvironment;
  return Object.keys(environment).filter((name) => !allowed.has(name));
}
