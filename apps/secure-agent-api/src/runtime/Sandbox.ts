import { CloudFileRequest, CloudFileResult, type CloudFiles } from "../ports/CloudFiles";
import { developmentWorkspace, runCheck, stageCheck } from "./WorkspaceCheck";
import type { Outbound } from "./EnvironmentOutbound";
import { type RuntimeAccess, archivePrefix } from "@repo/worker-protocol/private/cloud-filesystem";
import { DirectoryBackup, Files, type DirectoryBackupRecord } from "@cloudflare/sandbox";
import { DurableObject } from "cloudflare:workers";
import type { Env } from "../index";
import type { Sandbox as SandboxPort } from "../ports/Sandbox";
import type { ToolboxCommandExecutionOptions } from "../toolbox/contracts/ToolboxSession";

const WORKSPACE_IDLE_MS = 10 * 60_000;
const DRAFT_IDLE_MS = 5 * 60_000;

function checkDeadline(deadline: number) {
  const remaining = deadline - Date.now();
  if (!Number.isSafeInteger(remaining) || remaining <= 0 || remaining > 120_000) throw new Error("Check expired");
  return AbortSignal.timeout(remaining);
}

interface Reservation {
  generation: string;
  idleMs: number;
}

export class Sandbox extends DurableObject<Env> implements SandboxPort {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Workerd resets the idle timer when the object is reloaded.
    const reservation = this.reservation;
    if (this.container.running && reservation) {
      void ctx.blockConcurrencyWhile(() =>
        this.container.setInactivityTimeout(reservation.idleMs),
      );
    }
  }

  private get container(): Container {
    if (!this.ctx.container)
      throw new Error("Sandbox container is not configured");
    return this.ctx.container;
  }

  // An alarm scheduled by SDK 0.x may still be delivered after the cutover.
  async alarm(): Promise<void> {}

  private get reservation(): Reservation | undefined {
    return this.ctx.storage.kv.get<Reservation>("sandbox:reservation");
  }

  private get readyContainer(): Container {
    const container = this.container;
    if (!container.running || !this.reservation)
      throw new Error("Container is not running.");
    return container;
  }

  private async release(): Promise<void> {
    const reservation = this.reservation;
    if (!reservation) return;
    await this.capacity.release(this.ctx.id.toString(), reservation.generation);
    this.ctx.storage.kv.delete("sandbox:reservation");
  }

  private get capacity() {
    return this.env.SANDBOX_CAPACITY.getByName("instances");
  }

  isRunning(): boolean {
    return this.container.running;
  }

  // Rejecting blockConcurrencyWhile resets the object and invalidates cached
  // stubs. Surface admission and cleanup failures after unlocking instead.
  private async withLifecycleLock(
    operation: () => Promise<void>,
  ): Promise<void> {
    const failure = await this.ctx.blockConcurrencyWhile(async () => {
      try {
        await operation();
      } catch (error) {
        return { error };
      }
    });
    if (failure) throw failure.error;
  }

  async prepareNetwork(unrestricted: boolean) {
    await this.ensureRunning(this.ctx.id.name?.startsWith("preview-") ? "basic" : "lite", unrestricted);
  }

  async activateNetwork(access: RuntimeAccess) {
    const { policy, values } = access;
    if (!this.container.running || this.ctx.storage.kv.get("network:mode") !== (policy.unrestricted ? "open" : "restricted"))
      throw new Error("Missing environment isolation");
    const binding = this.ctx.exports.EnvironmentOutbound({ props: { policy: {
      packages: policy.packages, domains: policy.domains, unrestricted: policy.unrestricted, secrets: policy.secrets,
    }, values } satisfies Outbound });
    await this.container.interceptAllOutboundHttp(binding);
    await this.container.interceptOutboundHttps("*", binding);
    this.ctx.storage.kv.put("network:variables", policy.variables);
    this.ctx.storage.kv.put("network:ports", policy.ports);
  }

  protected async ensureRunning(instance: "basic" | "lite" = "lite", unrestricted?: boolean): Promise<void> {
    if (this.container.running && unrestricted === undefined) return;
    await this.withLifecycleLock(async () => {
      const container = this.container;
      if (container.running) {
        if (unrestricted !== undefined) throw new Error("A new container is required for network isolation");
        return;
      }
      if (unrestricted === undefined && this.ctx.storage.kv.get("network:mode"))
        throw new Error("The controlled environment expired. Start a fresh checkout.");
      const image = container.images.sandbox;
      if (!image) throw new Error("Sandbox image is not configured");
      const id = this.ctx.id.toString();
      const generation = await this.capacity.reserve(id);
      try {
        const name = this.ctx.id.name;
        const check = name?.startsWith("check-");
        if (check && (!developmentWorkspace(this.env) || unrestricted !== undefined)) throw new Error("Invalid check");
        const draft = name?.startsWith("draft-");
        const idleMs = check ? 120_000 : draft
          ? DRAFT_IDLE_MS
          : WORKSPACE_IDLE_MS;
        this.ctx.storage.kv.put("sandbox:reservation", { generation, idleMs });
        this.ctx.storage.kv.delete("network:variables");
        this.ctx.storage.kv.delete("network:ports");
        this.ctx.storage.kv.delete("network:mode");
        // Register HTTPS before startup so the container receives its CA certificate.
        const bootstrap = unrestricted === undefined ? undefined : this.ctx.exports.EnvironmentOutbound({
          props: { policy: { unrestricted: false, packages: false, domains: ["github.com"], secrets: [] }, values: [] },
        });
        if (bootstrap) await container.interceptOutboundHttps("*", bootstrap);
        // Git pack inflation, indexing and monorepo builds are CPU-bound.
        // Keep previews and the signed runner on their existing profiles.
        // Draft builders must install dependencies and compile within 240s.
        let profile: ContainerStartupOptions["instance"] = instance;
        if (developmentWorkspace(this.env)) {
          if (draft) profile = "standard-4";
          else if (check || /^sb-[0-9a-f]{60}$/.test(name ?? "")) profile = "standard-2";
        }
        container.start({ image, instance: profile, enableInternet: check ? false : unrestricted ?? true });
        if (bootstrap) {
          // DirectoryBackup needs its own hostname before the HTTP catch-all.
          // Initially deny all requests. Only restore() can grant a scoped read.
          await new DirectoryBackup(container, this.ctx.exports.DirectoryBackupGateway, { binding: "ARTIFACTS" }).intercept();
          await container.interceptAllOutboundHttp(bootstrap);
          const setup = await container.exec(["/bin/sh", "-ec",
            "cp /etc/cloudflare/certs/cloudflare-containers-ca.crt /usr/local/share/ca-certificates/legioncode.crt && update-ca-certificates"]);
          if ((await setup.output()).exitCode !== 0) throw new Error("Environment HTTPS trust unavailable");
          this.ctx.storage.kv.put("network:mode", unrestricted ? "open" : "restricted");
        }
        await container.setInactivityTimeout(idleMs);
      } catch (error) {
        if (container.running) await container.destroy();
        await this.release();
        throw error;
      }
    });
  }

  async exec(argv: string[], options?: ToolboxCommandExecutionOptions) {
    const name = this.ctx.id.name;
    // Reserve headroom for package managers and the on-demand X server.
    await this.ensureRunning(name?.startsWith("preview-") || name?.startsWith("draft-") ? "basic" : "lite");
    return this.execIfRunning(argv, options);
  }

  // Borrowed checkouts must never provision, retry or dispatch into a replacement.
  async execIfRunning(
    argv: string[],
    options: ToolboxCommandExecutionOptions = {},
  ) {
    const container = this.readyContainer;
    const env: Record<string, string> = { HOME: "/root", LANG: "C.UTF-8" };
    // Never inject user variables into Git credential handling or trusted preparation helpers.
    if (argv[0] === "bash" && argv[1] === "-lc") {
      for (const entry of this.ctx.storage.kv.get<RuntimeAccess["policy"]["variables"]>("network:variables") ?? [])
        env[entry.key] = entry.value;
    }
    for (const [name, value] of Object.entries(options.env ?? {})) {
      if (value !== undefined) env[name] = value;
    }
    const signal =
      options.timeoutMs && options.timeoutMs > 0
        ? AbortSignal.timeout(options.timeoutMs)
        : undefined;
    const process = await container.exec(argv, {
      cwd: options.cwd ?? "/root",
      env,
      signal,
    });
    const { exitCode, stdout, stderr } = await process.output();
    if (signal?.aborted) throw new Error("Toolbox execution timed out");
    const decoder = new TextDecoder();
    return {
      exitCode,
      stdout: decoder.decode(stdout),
      stderr: decoder.decode(stderr),
    };
  }

  // Only a bounded, read-only response is returned. No cookies, redirects,
  // scripts or response headers from an untrusted origin reach the client.
  async previewHttp(port: number) {
    if (!this.ctx.storage.kv.get<number[]>("network:ports")?.includes(port))
      throw new Error("Port unavailable");
    const response = await this.readyContainer.getTcpPort(port).fetch("http://localhost/", {
      redirect: "manual", signal: AbortSignal.timeout(5000),
    });
    const reader = response.body?.getReader();
    const decoder = new TextDecoder();
    let body = "";
    let remaining = 131072;
    if (reader) try {
      while (remaining > 0) {
        const chunk = await reader.read();
        if (chunk.done) break;
        body += decoder.decode(chunk.value.subarray(0, remaining), { stream: true });
        remaining -= chunk.value.length;
      }
    } finally { await reader.cancel(); }
    return { kind: "http" as const, body: body + decoder.decode(), status: response.status };
  }

  // The original workspace is only an archive source. Do not follow symlinks,
  // include Git internals or start another instance to replace a lost checkout.
  async copyForCheck(sandboxId: string, root: string, target: string, deadline: number) {
    if (!developmentWorkspace(this.env) || !/^sb-[0-9a-f]{60}$/.test(sandboxId) ||
        this.env.Sandbox.idFromName(sandboxId).toString() !== this.ctx.id.toString() ||
        !/^\/home\/sandbox\/checkouts\/[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(root) ||
        !/^check-[a-f0-9-]{36}$/.test(target)) throw new Error("Invalid check source");
    // Stream compressed dependencies directly to the disposable runner. A
    // restored monorepo can exceed a gigabyte before the command even starts.
    const archive = await this.readyContainer.exec(["/bin/sh", "-ec",
      'test "$(realpath -e "$1")" = "$1"; exec /usr/bin/tar -C "$1" --exclude=.git -I "/usr/bin/gzip -1" -cf - .', "export", root],
      { stdout: "pipe", stderr: "ignore", signal: checkDeadline(deadline) });
    if (!archive.stdout) throw new Error("Missing workspace stream");
    const [status] = await Promise.all([archive.exitCode,
      this.env.Sandbox.getByName(target).receiveCheck(archive.stdout, deadline)]);
    if (status !== 0) throw new Error("Workspace changed while preparing check");
  }

  async receiveCheck(archive: ReadableStream, deadline: number) {
    if (!developmentWorkspace(this.env) || !this.ctx.id.name?.startsWith("check-") || this.container.running)
      throw new Error("Fresh check required");
    const signal = checkDeadline(deadline);
    await this.ensureRunning("basic");
    await stageCheck(this.readyContainer, archive, signal);
  }

  async executeCheck(command: string, cwd: string, deadline: number) {
    if (!developmentWorkspace(this.env) || !this.ctx.id.name?.startsWith("check-")) throw new Error("Invalid check");
    return runCheck(this.readyContainer, command, cwd, checkDeadline(deadline));
  }

  /** Only the original running WorkspaceSandbox may service a file request. */
  async checkoutFile(sandboxId: string, root: string, input: Parameters<CloudFiles>[0]) {
    if (this.env.ENVIRONMENT !== "development" || !/^sb-[0-9a-f]{60}$/.test(sandboxId) ||
        this.env.Sandbox.idFromName(sandboxId).toString() !== this.ctx.id.toString())
      throw new Error("Cloud checkout unavailable");
    const request = CloudFileRequest.parse(input);
    const process = await this.readyContainer.exec(
      ["/usr/bin/python3", "-I", "/opt/legioncode/checkout-files.py", root],
      { stdin: new Response(JSON.stringify(request)).body!, signal: AbortSignal.timeout(10000) },
    );
    const result = await process.output();
    if (result.exitCode !== 0) throw new Error("Cloud file operation failed");
    return CloudFileResult.parse(JSON.parse(new TextDecoder().decode(result.stdout)));
  }

  async readFile(path: string): Promise<string> {
    const response = await new Files(this.readyContainer).readFile(path);
    return response.text();
  }

  async writeFile(path: string, content: string): Promise<void> {
    // Files only operate on a prepared workspace. A lost draft must fail closed.
    await new Files(this.readyContainer).writeFile(path, content);
  }

  private environmentStorage(owner: string) {
    return new DirectoryBackup(this.readyContainer, this.ctx.exports.DirectoryBackupGateway, {
      binding: "ARTIFACTS", prefix: archivePrefix(owner),
    });
  }

  // A preview owns one disposable checkout. Racing viewers cannot clone into
  // a running desktop or supply its GUI processes with a fresh Git credential.
  async claimPreview(): Promise<"busy" | "ready" | "start"> {
    if (!this.ctx.id.name?.startsWith("preview-")) throw new Error("Invalid preview");
    const until = this.ctx.storage.kv.get<number>("preview:starting");
    if (until && until > Date.now()) return "busy";
    if (this.container.running && !until) return "ready";
    // A disconnected client can interrupt restoration. Never reuse a partial tree.
    if (this.container.running) {
      await this.destroy();
      return this.claimPreview();
    }
    this.ctx.storage.kv.put("preview:starting", Date.now() + 300_000);
    return "start";
  }

  async finishPreview() {
    if (!this.ctx.id.name?.startsWith("preview-")) throw new Error("Invalid preview");
    this.ctx.storage.kv.delete("preview:starting");
  }

  async captureEnvironment(owner: string) {
    if (!this.ctx.id.name?.startsWith("draft-")) throw new Error("A disposable builder is required");
    return this.environmentStorage(owner).backup({
      dir: "/opt/legioncode/prepared", signal: AbortSignal.timeout(180_000),
    });
  }

  async restoreEnvironment(owner: string, record: Pick<DirectoryBackupRecord, "id" | "size" | "sha256">) {
    await this.environmentStorage(owner).restore({
      id: record.id, sha256: record.sha256, size: record.size,
      dir: "/opt/legioncode/prepared", format: "tar+zstd/1",
    }, { signal: AbortSignal.timeout(180_000) });
  }

  async destroy(): Promise<void> {
    await this.withLifecycleLock(async () => {
      if (this.container.running) await this.container.destroy();
      this.ctx.storage.kv.delete("network:variables");
      this.ctx.storage.kv.delete("network:ports");
      this.ctx.storage.kv.delete("network:mode");
      await this.release();
    });
  }
}
