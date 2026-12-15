import { deleteHostedAccount } from "@legioncode/sdk";
import { forgetOfflineAccount, offlineAccount, rememberOfflineAccount } from "./account-profile";
import { signInThroughBrowser } from "./hosted-browser-sign-in";
import { type BrowserWindow, session, type Session } from "electron";
import { GitHubSessionResponseSchema } from "@repo/shared-types";
import type { HostedAccountCommand, HostedAccountSnapshot } from "../shared/hosted-account";
import { HostedRequestScopeSchema, type HostedRequestScope } from "../shared/hosted-request";
import { DESKTOP_HOSTED_TARGET } from "./hosted-target";

const { brainOrigin: BRAIN, partition, target } = DESKTOP_HOSTED_TARGET;
type DeleteCommand = Extract<HostedAccountCommand, { operation: "delete-account" }>;
const MAX_SESSION_BYTES = 64 * 1024;

/** The Web cookie-session owner authenticates this isolated, persistent jar. */
export class DesktopHostedAccount {
  private readonly session: Session;
  private generation = 0;
  private snapshot: HostedAccountSnapshot = { target, state: "signed_out", generation: 0 };
  private connection: Promise<HostedAccountSnapshot> | null = null;
  private statusRead: { generation: number; promise: Promise<HostedAccountSnapshot> } | null = null;
  private disconnection: Promise<HostedAccountSnapshot> | null = null;
  private readonly pending = new Set<Promise<unknown>>();
  private closing = false;
  private browser?: AbortController;
  private reopen: (() => Promise<void>) | null = null;

  async browserAction(action: "cancel-login" | "reopen-login") {
    if (action === "cancel-login") this.browser?.abort();
    else await this.reopen?.();
    return this.snapshot;
  }

  constructor() {
    this.session = session.fromPartition(partition);
    this.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    this.session.setPermissionCheckHandler(() => false);
    this.session.on("will-download", (event) => event.preventDefault());
  }

  private publish(state: HostedAccountSnapshot["state"], account?: HostedAccountSnapshot["account"]): HostedAccountSnapshot {
    this.snapshot = { target, state, generation: this.generation, ...(account ? { account } : {}) };
    return this.snapshot;
  }

  private track<T>(operation: Promise<T>): Promise<T> {
    this.pending.add(operation);
    void operation.then(() => this.pending.delete(operation), () => this.pending.delete(operation));
    return operation;
  }

  currentScope(): HostedRequestScope | null {
    const { state, account, generation } = this.snapshot;
    if (this.closing || this.disconnection || state !== "signed_in" || !account?.cloudAccess) return null;
    return { target, accountId: account.id, generation };
  }

  /** Main-only session loan. Logout/quit fence new loans and drain the original operation. */
  run<T>(scope: HostedRequestScope, operation: (session: Session) => Promise<T>): Promise<T> {
    return this.runWithScopeCheck(scope, operation);
  }

  runWithScopeCheck<T>(
    scope: HostedRequestScope,
    operation: (session: Session, assertCurrent: () => void) => Promise<T>,
  ): Promise<T> {
    const captured = Object.freeze(HostedRequestScopeSchema.parse(scope));
    const assertCurrent = () => {
      if (captured.target !== target || this.closing || this.disconnection || this.snapshot.state !== "signed_in" ||
          captured.generation !== this.generation || !this.snapshot.account?.cloudAccess || captured.accountId !== this.snapshot.account.id) {
        throw new Error("Hosted account changed");
      }
    };
    assertCurrent();
    // Register before invoking a collaborator which may start a real request.
    return this.track(Promise.resolve().then(async () => {
      assertCurrent();
      const result = await operation(this.session, assertCurrent);
      assertCurrent();
      return result;
    }));
  }

  private async readSession(generation: number): Promise<HostedAccountSnapshot> {
    return this.track((async () => {
      const response = await this.session.fetch(`${BRAIN}/auth/session`, {
        credentials: "include", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15_000),
      });
      if (this.closing || generation !== this.generation) throw new Error("Account changed");
      if (response.status === 401 || response.status === 403) {
        forgetOfflineAccount();
        return this.publish("signed_out");
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error("Hosted account is unavailable");
      }
      const reader = response.body?.getReader();
      if (!reader) throw new Error("Hosted account response is unavailable");
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      try {
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          bytes += next.value.byteLength;
          if (bytes > MAX_SESSION_BYTES) throw new Error("Hosted account response is too large");
          chunks.push(next.value);
        }
      } finally {
        await reader.cancel();
        reader.releaseLock();
      }
      const body = new Uint8Array(bytes);
      let offset = 0;
      for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
      const parsed = GitHubSessionResponseSchema.parse(JSON.parse(new TextDecoder().decode(body)));
      if (this.closing || generation !== this.generation) throw new Error("Hosted account changed");
      if (parsed.authenticated) {
        try { rememberOfflineAccount(parsed.user); }
        catch {
          forgetOfflineAccount();
          console.warn("Offline access could not be saved on this device");
        }
      } else forgetOfflineAccount();
      return parsed.authenticated
        ? this.publish("signed_in", parsed.user)
        : this.publish("signed_out");
    })());
  }

  async status(): Promise<HostedAccountSnapshot> {
    if (this.closing) throw new Error("Desktop is closing");
    if (this.disconnection) return this.disconnection;
    if (this.connection) return this.connection;
    if (this.snapshot.state === "sign_out_failed") return this.snapshot;
    const generation = this.generation;
    if (this.statusRead?.generation === generation) return this.statusRead.promise;

    // A late response to a concurrent status read could invalidate a verified session.
    const promise = this.readSession(generation).catch(() => {
      if (generation !== this.generation || this.closing) return this.snapshot;
      const account = offlineAccount();
      return account ? this.publish("offline", account) : this.publish("unavailable");
    }).finally(() => {
      if (this.statusRead?.promise === promise) this.statusRead = null;
    });
    this.statusRead = { generation, promise };
    return promise;
  }

  connect(parent: BrowserWindow, operationName: HostedAccountCommand["operation"]): Promise<HostedAccountSnapshot> {
    if (this.closing) return Promise.reject(new Error("Desktop is closing"));
    if (this.disconnection) return Promise.reject(new Error("Hosted sign-out is pending"));
    if (this.snapshot.state === "sign_out_failed") return Promise.reject(new Error("Retry hosted sign-out first"));
    if (this.connection) return this.connection;
    const generation = ++this.generation;
    const owner = this.snapshot.account?.id;
    this.publish("connecting");
    const operation = this.authorize(parent, generation, operationName, owner);
    this.connection = operation;
    void operation.finally(() => { if (this.connection === operation) this.connection = null; }).catch(() => undefined);
    return operation;
  }

  private async authorize(parent: BrowserWindow, generation: number,
    action: HostedAccountCommand["operation"], owner?: string): Promise<HostedAccountSnapshot> {
    const provider = action.endsWith("google") ? "google" : "github";
    const intent = action === "reauthorize" ? "reauthorize" : action.startsWith("link-") ? "link" : "login";
    try {
      if (action.startsWith("unlink-") || action === "remove-repositories") {
        const response = await this.session.fetch(BRAIN + "/auth/remove", {
          credentials: "include", method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ owner, method: action === "remove-repositories" ? "repositories" : provider }),
        });
        if (!response.ok) throw new Error("Could not remove connection");
      } else {
        this.browser = new AbortController();
        const completed = await signInThroughBrowser({
          window: parent, brainOrigin: BRAIN, hostedSession: this.session, intent, provider, owner,
          signal: this.browser.signal, onReady: reopen => { this.reopen = reopen; },
        });
        this.browser = undefined;
        if (!completed && intent === "login") return this.publish("signed_out");
      }
      return await this.readSession(generation);
    } catch {
      if (generation !== this.generation || this.closing) return this.snapshot;
      const result = await this.readSession(generation).catch(() => this.publish("unavailable"));
      if (result.state === "signed_in") throw new Error("Account update failed");
      return result;
    }
  }

  disconnect(deletion?: DeleteCommand): Promise<HostedAccountSnapshot> {
    if (this.closing) return Promise.reject(new Error("Desktop is closing"));
    if (this.disconnection) return this.disconnection;
    if (deletion && (this.snapshot.state !== "signed_in" || this.snapshot.account?.id !== deletion.owner ||
        this.connection || this.statusRead)) {
      return Promise.reject(new Error("Check your account before deleting"));
    }
    const operation = this.revoke(deletion);
    this.disconnection = operation;
    void operation.finally(() => { if (this.disconnection === operation) this.disconnection = null; }).catch(() => undefined);
    return operation;
  }

  private async revoke(deletion?: DeleteCommand): Promise<HostedAccountSnapshot> {
    if (deletion) {
      await Promise.allSettled([...this.pending]);
      if (this.closing) throw new Error("Desktop is closing");
      const result = await deleteHostedAccount(BRAIN, (url, init) => this.session.fetch(url, init),
        deletion.owner, deletion.confirmation);
      if (result !== "deleted") return { ...this.snapshot, deletionBlocked: result };
    }
    const generation = ++this.generation;
    const account = this.snapshot.account;
    const offline = this.snapshot.state === "offline";
    forgetOfflineAccount();
    this.publish("unavailable");
    await this.connection;
    await Promise.allSettled([...this.pending]);
    // Revoke before erasing the jar. Failed revocation remains visible and retryable.
    try {
      if (!offline && !deletion) {
        const response = await this.session.fetch(`${BRAIN}/auth/logout`, {
          method: "POST", credentials: "include", redirect: "error", signal: AbortSignal.timeout(15_000),
        });
        await response.body?.cancel();
        if (!response.ok) throw new Error("Hosted sign-out failed");
      }
      await this.session.clearStorageData();
      await this.session.cookies.flushStore();
      if (this.closing || generation !== this.generation) return this.snapshot;
      return this.publish("signed_out");
    } catch {
      if (this.closing || generation !== this.generation) return this.snapshot;
      return this.publish("sign_out_failed", account);
    }
  }

  async close(): Promise<void> {
    this.closing = true;
    this.browser?.abort();
    ++this.generation;
    await this.connection;
    await this.disconnection;
    await Promise.allSettled([...this.pending]);
    await this.session.cookies.flushStore();
  }
}
