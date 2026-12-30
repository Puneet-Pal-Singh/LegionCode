import { deleteHostedAccount } from "@legioncode/sdk";
import { forgetOfflineAccount, hasSavedSession, localAccount, offlineAccount, rememberOfflineAccount, restoreSignIn } from "./account-profile";
import { signInThroughBrowser } from "./hosted-browser-sign-in";
import { type BrowserWindow, session, type Session } from "electron";
import { readHostedSession } from "./hosted-session";
import type { HostedAccountCommand, HostedAccountSnapshot } from "../shared/hosted-account";
import { HostedRequestScopeSchema, type HostedRequestScope } from "../shared/hosted-request";
import { DESKTOP_HOSTED_TARGET } from "./hosted-target";

const { brainOrigin: BRAIN, partition, target } = DESKTOP_HOSTED_TARGET;
const sessionOnlyByDefault = process.platform === "darwin" && target === "development";
type DeleteCommand = Extract<HostedAccountCommand, { operation: "delete-account" }>;

/** Session-only sign-in must never open or modify the saved account's jar or offline file. */
export class DesktopHostedAccount {
  private hostedSession?: Session;
  private temporary = false;
  private generation = 0;
  private snapshot: HostedAccountSnapshot = { target, sessionOnlyByDefault, state: "signed_out", generation: 0 };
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
    if (process.platform === "darwin" && hasSavedSession()) this.publish("saved");
  }

  // Persistent macOS sign-ins restore one cookie into an in-memory partition.
  private get session(): Session {
    if (this.hostedSession) return this.hostedSession;
    const hosted = this.temporary || process.platform === "darwin"
      ? session.fromPartition(`temporary-${crypto.randomUUID()}`, { cache: false })
      : session.fromPartition(partition);
    hosted.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    hosted.setPermissionCheckHandler(() => false);
    hosted.on("will-download", (event) => event.preventDefault());
    this.hostedSession = hosted;
    return hosted;
  }

  private publish(state: HostedAccountSnapshot["state"], account?: HostedAccountSnapshot["account"]): HostedAccountSnapshot {
    this.snapshot = { target, sessionOnlyByDefault, state, generation: this.generation, ...(account ? { account } : {}) };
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

  private async readSession(generation: number, resume = false): Promise<HostedAccountSnapshot> {
    return this.track((async () => {
      if (resume && !this.temporary && !this.snapshot.account) await restoreSignIn(this.session);
      if (this.closing || generation !== this.generation) throw new Error("Hosted account changed");
      const parsed = await readHostedSession(this.session, AbortSignal.timeout(15_000));
      if (this.closing || generation !== this.generation) throw new Error("Hosted account changed");
      if (parsed.authenticated && !this.temporary) {
        try { await rememberOfflineAccount(parsed.user, this.session, () => !this.closing && generation === this.generation); }
        catch {
          if (this.closing || generation !== this.generation) throw new Error("Hosted account changed");
          forgetOfflineAccount();
          console.warn("Offline access could not be saved on this device");
        }
      } else if (!parsed.authenticated && !this.temporary) forgetOfflineAccount();
      if (this.closing || generation !== this.generation) throw new Error("Hosted account changed");
      return parsed.authenticated
        ? this.publish("signed_in", parsed.user)
        : this.publish("signed_out");
    })());
  }

  async status(operation: "status" | "resume" = "status"): Promise<HostedAccountSnapshot> {
    if (this.closing) throw new Error("Desktop is closing");
    if (this.disconnection) return this.disconnection;
    if (this.connection) return this.connection;
    if (this.snapshot.state === "sign_out_failed") return this.snapshot;
    const generation = this.generation;
    if (this.statusRead?.generation === generation) return this.statusRead.promise;

    // Mount, focus, timers and connectivity changes are passive. Only a user
    // choosing to resume or sign in should load a saved Mac account.
    if (process.platform === "darwin" && operation === "status" && !this.snapshot.account) {
      return this.snapshot;
    }

    if (operation === "resume" && !this.snapshot.account && this.temporary) {
      this.hostedSession = undefined;
      this.temporary = false;
    }
    const promise = this.readSession(generation, operation === "resume").catch(() => {
      if (generation !== this.generation || this.closing) return this.snapshot;
      const account = this.snapshot.account ? localAccount(this.snapshot.account)
        : !this.temporary && (operation === "resume" || process.platform !== "darwin") ? offlineAccount() : undefined;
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
    if (operationName.startsWith("temporary-") || operationName === "connect" || operationName === "google") {
      const temporary = operationName.startsWith("temporary-");
      if (this.snapshot.account || (temporary && !sessionOnlyByDefault)) {
        return Promise.reject(new Error("Sign out before changing sign-in mode"));
      }
      this.hostedSession = undefined;
      this.temporary = temporary;
    }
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
    const intent = action === "restore" || action === "reauthorize" ? action : action.startsWith("link-") ? "link" : "login";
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
          window: parent, hostedSession: this.session, intent, provider, owner,
          signal: this.browser.signal, onReady: reopen => { this.reopen = reopen; },
        });
        this.browser = undefined;
        if (!completed && intent === "login") {
          return this.publish(process.platform === "darwin" && hasSavedSession() ? "saved" : "signed_out");
        }
      }
      return await this.readSession(generation);
    } catch {
      if (generation !== this.generation || this.closing) return this.snapshot;
      if (this.temporary && intent === "login") {
        this.hostedSession = undefined;
        this.publish(hasSavedSession() ? "saved" : "signed_out");
        throw new Error("Temporary sign-in failed. Sign in again.");
      }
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
    if (!this.temporary) forgetOfflineAccount();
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
    await this.hostedSession?.cookies.flushStore();
  }
}
