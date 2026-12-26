import { CloudCliError } from "./errors.js";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { createServer } from "node:http";
import { createAppServerClient, createAppServerHttpTransport, type AppServerClient } from "@legioncode/sdk";
import { GitHubSessionResponseSchema } from "@repo/shared-types";

const app = "https://app-dev.legioncode.dev";
const brain = "https://brain-dev.legioncode.dev";
const service = "dev.legioncode.cli.development";
const powershell = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
const psOptions = ["-NoProfile", "-NonInteractive", "-Command"];
const storageError = "Could not access the development CLI credential store. Check your local storage permissions.";
const signIn = "Sign in with legioncode login.";

function checkedToken(value: string): string {
  // Only a dedicated native handoff session. Never accept a browser cookie jar.
  if (!/^[A-Za-z0-9_-]{43}$/u.test(value)) throw new CloudCliError("Invalid development CLI session. " + signIn);
  return value;
}

// Keep the CLI session separate from Desktop and browser credentials.
function macSession(action: "read" | "write" | "remove", value: string): string {
  const directory = join(homedir(), "Library", "Application Support", service);
  const path = join(directory, "auth.json");
  try {
    if (action === "write") mkdirSync(directory, { mode: 0o700, recursive: true });
    const dir = lstatSync(directory, { throwIfNoEntry: false });
    if (!dir && action !== "write") return "";
    if (!dir?.isDirectory() || dir.uid !== process.getuid?.() || (dir.mode & 0o7777) !== 0o700)
      throw new CloudCliError(storageError);
    if (action === "write") {
      const temporary = path + "." + randomBytes(16).toString("hex");
      writeFileSync(temporary, JSON.stringify({ session: checkedToken(value) }), { mode: 0o600, flag: "wx" });
      try { renameSync(temporary, path); }
      finally { rmSync(temporary, { force: true }); }
      return "";
    }
    if (action === "remove") {
      rmSync(path, { force: true });
      return "";
    }
    if (!lstatSync(path, { throwIfNoEntry: false })) return "";
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = fstatSync(fd);
      if (!info.isFile() || info.uid !== dir.uid || info.nlink !== 1 || info.size > 4096 ||
          (info.mode & 0o7777) !== 0o600) throw new CloudCliError(storageError);
      const record = JSON.parse(readFileSync(fd, "utf8"));
      if (typeof record?.session !== "string") throw new CloudCliError(storageError);
      return checkedToken(record.session);
    } finally {
      closeSync(fd);
    }
  } catch {
    throw new CloudCliError(storageError);
  }
}

function store(action: "read" | "write" | "remove", value = ""): string {
  const run = (file: string, args: string[], input?: string) => {
    const result = spawnSync(file, args, {
      encoding: "utf8", input, timeout: 20_000, maxBuffer: 4096, windowsHide: true,
    });
    if (result.error || result.status !== 0) {
      if (action === "read" && !result.error && (process.platform === "linux"
        ? result.status === 1 && !result.stderr.trim() : result.status === 44)) return "";
      throw new CloudCliError(storageError);
    }
    return result.stdout.trim();
  };
  if (action === "write") checkedToken(value);
  if (process.platform === "darwin") return macSession(action, value);
  if (process.platform === "linux") {
    const key = ["application", service, "account", "cli"];
    if (action === "write") return run("/usr/bin/secret-tool", ["store", "--label=LegionCode CLI (dev)", ...key], value);
    return run("/usr/bin/secret-tool", [action === "read" ? "lookup" : "clear", ...key]);
  }
  if (process.platform === "win32") {
    const vault = "$ErrorActionPreference='Stop';" +
      "$vault=[Windows.Security.Credentials.PasswordVault,Windows.Security.Credentials,ContentType=WindowsRuntime]::new();" +
      "$key='" + service + "';";
    const command = action === "write"
      ? "$vault.Add([Windows.Security.Credentials.PasswordCredential]::new($key,'cli',[Console]::In.ReadToEnd()))"
      : "try{$entry=$vault.Retrieve($key,'cli')}catch{if($_.Exception.HResult -eq -2147023728){exit 44};throw};" +
        (action === "read" ? "$entry.RetrievePassword();[Console]::Write($entry.Password)" : "$vault.Remove($entry)");
    return run(powershell, [...psOptions, vault + command], value);
  }
  throw new CloudCliError("Set LEGIONCODE_CLOUD_SESSION to a dedicated development CLI session on this platform.");
}

function credential() {
  const value = process.env.LEGIONCODE_CLOUD_SESSION ?? store("read");
  if (!value) throw new CloudCliError(signIn);
  return checkedToken(value);
}

async function auth(path: "/auth/session" | "/auth/logout", token: string) {
  return fetch(brain + path, {
    method: path === "/auth/session" ? "GET" : "POST",
    headers: { Cookie: "legioncode_session=" + token },
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(15_000),
  }).catch(() => { throw new CloudCliError("Development account service unavailable."); });
}

async function ownerOf(token: string): Promise<string> {
  const response = await auth("/auth/session", token);
  if (!response.ok) {
    await response.body?.cancel();
    throw new CloudCliError(response.status === 401 || response.status === 403 ? signIn : "Development account unavailable.");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new CloudCliError("Missing development account response.");
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > 64 * 1024) throw new CloudCliError("Development account response too large.");
      chunks.push(part.value);
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
  let body: unknown;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new CloudCliError("Invalid development account response.");
  }
  const session = GitHubSessionResponseSchema.safeParse(body);
  if (!session.success) throw new CloudCliError("Invalid development account response.");
  if (!session.data.authenticated) throw new CloudCliError(signIn);
  if (!session.data.user.cloudAccess) throw new CloudCliError("This account needs LegionCode Cloud access.");
  return session.data.user.id;
}

export async function account(): Promise<{ owner: string; client: AppServerClient }> {
  const token = credential();
  const owner = await ownerOf(token);
  const client = createAppServerClient({
    clientId: "legioncode-cli", clientVersion: "0.1.0",
    transport: createAppServerHttpTransport({
      baseUrl: brain, timeoutMs: 120_000, acceptThreadInputConflict: true, responsePreviewLimit: 0,
      requestHeaders: ({ method }) => ({
        "X-LegionCode-Account": owner, "X-LegionCode-AppServer-Method": method,
      }),
      fetchImpl: (url, options) => {
        if (url !== brain + "/app-server/request") throw new CloudCliError("Unexpected Cloud endpoint.");
        const headers = new Headers(options?.headers);
        headers.set("Cookie", "legioncode_session=" + token);
        return fetch(url, { ...options, headers, redirect: "error" });
      },
    }),
  });
  return { owner, client };
}

async function revoke(token: string) {
  const response = await auth("/auth/logout", token);
  await response.body?.cancel();
  if (!response.ok) throw new CloudCliError("Could not confirm development sign-out. Retry legioncode logout.");
}

export async function logout(): Promise<void> {
  const token = credential();
  await revoke(token);
  if (process.env.LEGIONCODE_CLOUD_SESSION === undefined && store("read") === token) store("remove");
}

async function redeem(code: string, verifier: string) {
  const response = await fetch(brain + "/auth/desktop/redeem", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code, verifier }),
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20_000),
  }).catch(() => { throw new CloudCliError("Development sign-in service unavailable."); });
  // This response issues a new CLI session. No browser profile or Desktop credentials are accessed.
  const prefix = "legioncode_session=";
  const entries = response.headers.getSetCookie().filter(entry => entry.startsWith(prefix));
  const [pair, ...attributes] = (entries[0] ?? "").split(/;\s*/u);
  const flags = attributes.map(flag => flag.toLowerCase());
  if (response.status !== 204 || entries.length !== 1 || !pair || !flags.includes("secure") ||
      !flags.includes("httponly") || !flags.includes("path=/") || flags.some(flag => flag.startsWith("domain=")) ||
      !flags.some(flag => /^max-age=[1-9]\d*$/u.test(flag))) throw new CloudCliError("Cloud sign-in was rejected.");
  const token = checkedToken(pair.slice(prefix.length));
  try {
    await ownerOf(token);
    store("write", token);
    if (store("read") !== token) throw new CloudCliError(storageError);
  } catch (error) {
    await revoke(token).catch(() => {
      throw new CloudCliError("Cloud sign-in could not be saved and revocation was not confirmed.");
    });
    throw error;
  }
}

function openBrowser(url: string) {
  // Only public authorization parameters are passed to the browser. The verifier never leaves this process until redemption.
  const windows = process.platform === "win32";
  const child = spawn(windows ? powershell : process.platform === "darwin" ? "/usr/bin/open" : "/usr/bin/xdg-open",
    windows ? [...psOptions, "Start-Process -FilePath ([Console]::In.ReadToEnd())"] : [url],
    { stdio: ["pipe", "ignore", "ignore"], windowsHide: true });
  return new Promise<void>((resolve, reject) => {
    const failed = () => reject(new CloudCliError("Could not open the system browser."));
    child.once("error", failed);
    child.stdin.once("error", failed);
    child.stdin.end(windows ? url : undefined);
    child.once("close", status => status === 0 ? resolve() : failed());
    child.unref();
  });
}

export async function login(provider: "github" | "google"): Promise<void> {
  if (process.env.LEGIONCODE_CLOUD_SESSION !== undefined) throw new CloudCliError("Unset LEGIONCODE_CLOUD_SESSION before browser login.");
  if (provider !== "github" && provider !== "google") throw new CloudCliError("Unsupported sign-in provider.");
  const start = new URL("/login", app);
  start.searchParams.set("provider", provider);
  const ready = await fetch(start, { method: "HEAD", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(8000) })
    .catch(() => null);
  if (ready?.status !== 204 || ready.headers.get("X-LegionCode-Desktop-Login") !== "ready") {
    throw new CloudCliError("Development browser sign-in is unavailable.");
  }
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const server = createServer({ headersTimeout: 5000, maxHeaderSize: 4096 });
  let timer: NodeJS.Timeout | undefined;
  try {
    await once(server.listen(0, "127.0.0.1"), "listening");
    const address = server.address();
    if (!address || typeof address === "string" || address.port < 1024) throw new CloudCliError("Could not open the sign-in callback.");
    const callback = new URL("http://127.0.0.1:" + address.port + "/legioncode-auth");
    start.search = new URLSearchParams({ provider, state, challenge, intent: "login", callback: callback.href }).toString();
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => reject(new CloudCliError("Cloud sign-in timed out.")), 300_000);
      let accepted = false;
      server.on("request", (req, res) => {
        const send = (status: number, text: string) => {
          res.writeHead(status, {
            "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "Content-Type": "text/plain; charset=utf-8",
            "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'", Connection: "close",
          });
          res.end(text);
        };
        const prefix = callback.pathname + "?";
        const params = new URLSearchParams(req.url?.slice(prefix.length));
        const code = params.get("code");
        const error = params.get("error");
        if (accepted || req.method !== "GET" || req.headers.host !== callback.host || !req.url?.startsWith(prefix) ||
            params.get("state") !== state || params.size !== 2 ||
            !(code && /^[A-Za-z0-9_-]{43,1024}$/u.test(code) || error === "access_denied" || error === "sign_in_failed")) {
          return send(400, "Invalid sign-in callback.");
        }
        accepted = true;
        clearTimeout(timer);
        server.close();
        if (!code) {
          send(400, "Sign-in cancelled. Return to the CLI.");
          return reject(new CloudCliError("Cloud sign-in cancelled."));
        }
        void redeem(code, verifier).then(() => {
          send(200, "Signed in to LegionCode CLI. You can close this tab.");
          resolve();
        }, reason => {
          send(400, "Sign-in failed. Return to the CLI.");
          reject(reason);
        });
      });
      void openBrowser(start.href).catch(error => { if (!accepted) reject(error); });
    });
  } finally {
    clearTimeout(timer);
    server.close();
    server.closeAllConnections();
  }
}
