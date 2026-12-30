import { createHash } from "node:crypto";
import { z } from "zod";
import {
  RuntimeCredentialReferenceSchema,
  type RuntimeCredentialReference,
} from "@repo/platform-protocol/private/runtime-credential-reference";
import type { HarnessStartCommand } from "@repo/worker-protocol";
import type { CodexStdioTransport } from "./transport/CodexStdioTransport.js";
import type { CodexUsageReader } from "./CodexUsageReader.js";

export const directConfigurationFingerprint = createHash("sha256")
  .update(
    JSON.stringify({
      source: "legioncode-selected-provider-config-v1",
      configuration: null,
    }),
  )
  .digest("hex");

/** One captured vault reference owned by admission and its original process. */
export interface CodexSelectedApiKeyLease {
  readonly reference: Readonly<RuntimeCredentialReference>;
  readonly keyMaterialSha256: string;
  readonly connectionConfigFingerprint: string;
  readonly assertCurrent: (signal: AbortSignal) => Promise<() => boolean>;
  readonly withKey: (
    dispatch: (apiKey: string) => Promise<void>,
  ) => Promise<void>;
}

/** Private selected-key evidence. Compute at trusted connection setup, before
 * admission, from the vault's API-key record. Never bless a runtime-observed key.
 */
export function codexApiKeyIdentityFingerprint(apiKey: string): string {
  if (
    !apiKey ||
    apiKey.length > 65_536 ||
    apiKey.trim() !== apiKey ||
    // This route accepts a key, never a serialized OAuth/vault record.
    /[\s\0{}\[\]"]/u.test(apiKey)
  )
    throw new Error("Invalid selected Codex API key");
  return createHash("sha256")
    .update(
      JSON.stringify({ source: "codex-selected-api-key-0.167.0", apiKey }),
    )
    .digest("hex");
}

/** Payer translation only. The host retains credential custody and generation
 * fencing; this object cannot select another connection or refresh credentials.
 */
export class CodexAuthentication {
  private readonly keyLease: CodexSelectedApiKeyLease | null;
  private loginSubmitted = false;
  private established = false;
  private pendingLogin: {
    completed: boolean;
    resolve(): void;
    reject(error: Error): void;
  } | null = null;

  constructor(
    private readonly billingSource: "api_key" | "subscription",
    private readonly identityFingerprint: string,
    environment: Readonly<Record<string, string>>,
    modelProvider: string,
    selection: Pick<HarnessStartCommand["selection"], "connectionId" | "authOwnerGeneration">,
    keyLease: CodexSelectedApiKeyLease | null,
  ) {
    if (
      modelProvider !== "openai" ||
      [
        "OPENAI_BASE_URL",
        "OPENAI_ORGANIZATION",
        "OPENAI_PROJECT",
        "OPENAI_API_KEY",
        "CODEX_API_KEY",
        "AZURE_OPENAI_API_KEY",
        "CODEX_ACCESS_TOKEN",
      ].some((name) => environment[name] !== undefined)
    )
      throw new Error("Codex environment contains alternate credentials");
    if (billingSource === "api_key") {
      const reference = RuntimeCredentialReferenceSchema.safeParse(
        keyLease?.reference,
      );
      if (
        !keyLease ||
        !reference.success ||
        reference.data.providerId !== "openai" ||
        reference.data.connectionId !== selection.connectionId ||
        reference.data.ownerGeneration !== selection.authOwnerGeneration ||
        !/^[a-f0-9]{64}$/.test(keyLease.keyMaterialSha256) ||
        keyLease.connectionConfigFingerprint !==
          directConfigurationFingerprint ||
        typeof keyLease.assertCurrent !== "function" ||
        typeof keyLease.withKey !== "function"
      )
        throw new Error("Codex selected API-key binding unavailable");
    }
    if (billingSource === "subscription" && keyLease)
      throw new Error("Codex subscription cannot use an API-key lease");
    this.keyLease =
      keyLease &&
      Object.freeze({
        reference: Object.freeze({ ...keyLease.reference }),
        keyMaterialSha256: keyLease.keyMaterialSha256,
        connectionConfigFingerprint: keyLease.connectionConfigFingerprint,
        assertCurrent: keyLease.assertCurrent.bind(keyLease),
        withKey: keyLease.withKey.bind(keyLease),
      });
  }

  launchArgs(): readonly string[] {
    // The process provider used by account/read must match the thread provider.
    // The empty override restores Codex's built-in ChatGPT backend selection.
    if (this.billingSource === "subscription")
      return [
        "app-server",
        "-c",
        'model_provider="openai"',
        "-c",
        'openai_base_url=""',
      ];
    // 0.167 app-server deliberately disables ambient CODEX_API_KEY auth.
    // Its supported API-key login stores only in this process, never auth.json.
    // All overrides are non-secret and precede initialize/account/model startup.
    return [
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
  }

  async authorize(signal: AbortSignal): Promise<() => void> {
    try {
      signal.throwIfAborted();
      const canDeliver = await this.keyLease?.assertCurrent(signal);
      const check = () => {
        try {
          signal.throwIfAborted();
          if (this.keyLease && canDeliver?.() !== true)
            throw new Error("Codex selected custody unavailable");
        } catch {
          throw new Error("Codex selected custody unavailable");
        }
      };
      check();
      return check;
    } catch {
      throw new Error("Codex selected custody unavailable");
    }
  }

  async establish(
    transport: CodexStdioTransport,
    assertDispatch: () => void,
  ): Promise<void> {
    assertDispatch();
    if (this.loginSubmitted)
      throw new Error("Codex authentication already submitted");
    this.loginSubmitted = true;
    const lease = this.keyLease;
    if (!lease) {
      this.established = true;
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let submitted = false;
    let login: Promise<[unknown, void]> | undefined;
    try {
      await lease.withKey((apiKey) => {
        assertDispatch();
        if (
          submitted ||
          codexApiKeyIdentityFingerprint(apiKey) !== this.identityFingerprint ||
          createHash("sha256").update(apiKey).digest("hex") !==
            lease.keyMaterialSha256
        )
          throw new Error("Codex selected API-key material unavailable");
        submitted = true;
        // Install the notification owner only for the actual one-shot dispatch.
        const notifications = new Promise<void>((resolve, reject) => {
          this.pendingLogin = { completed: false, resolve, reject };
          timer = setTimeout(() => this.cancel(), 30_000);
          timer.unref();
        });
        void notifications.catch(() => undefined);
        login = Promise.all([
          transport.request("account/login/start", { type: "apiKey", apiKey }),
          notifications,
        ]);
        void login.catch(() => undefined);
        // Release the vault borrow after writing. The native results can settle later.
        return Promise.resolve();
      });
      if (!login) throw new Error("Codex login was not dispatched");
      const [result] = await login;
      assertDispatch();
      if (!z.object({ type: z.literal("apiKey") }).safeParse(result).success)
        throw new Error("Codex login receipt unavailable");
      this.established = true;
    } catch {
      // The vault and native RPC may both see key material. Never expose their errors or retry.
      throw new Error("Codex selected API-key login unavailable");
    } finally {
      if (timer) clearTimeout(timer);
      this.cancel();
    }
  }

  /** 0.167 sends login/completed then account/updated AFTER the RPC result.
   * Drain that exact pair before enforcing steady-state account-change fencing.
   */
  observeNotification(method: string, raw: unknown): boolean {
    const pending = this.pendingLogin;
    if (!pending) {
      if (
        this.billingSource === "api_key" &&
        [
          "account/login/completed",
          "account/updated",
          "account/gatewayOAuth/changed",
        ].includes(method)
      )
        throw new Error("Codex selected account changed outside login");
      return false;
    }
    if (method === "account/login/completed") {
      if (
        pending.completed ||
        !z
          .object({ loginId: z.null(), success: z.literal(true) })
          .safeParse(raw).success
      )
        throw new Error("Codex selected API-key login unavailable");
      pending.completed = true;
      return true;
    }
    if (method === "account/updated") {
      if (
        !pending.completed ||
        !z
          .object({ authMode: z.literal("apikey"), planType: z.null() })
          .safeParse(raw).success
      )
        throw new Error("Codex selected API-key login unavailable");
      this.pendingLogin = null;
      pending.resolve();
      return true;
    }
    if (method === "account/gatewayOAuth/changed")
      throw new Error("Codex selected API-key login unavailable");
    return false;
  }

  cancel(): void {
    const pending = this.pendingLogin;
    this.pendingLogin = null;
    pending?.reject(new Error("Codex selected API-key login unavailable"));
  }

  async verify(reader: CodexUsageReader): Promise<void> {
    if (!this.established)
      throw new Error("Codex authentication not established");
    const account = await reader.account();
    if (
      !account.requiresOpenaiAuth ||
      account.route !== this.billingSource ||
      (this.billingSource === "subscription" &&
        (account.identityFingerprint === null ||
          account.identityFingerprint !== this.identityFingerprint))
    )
      throw new Error(
        "Codex account identity or payer differs from selected connection",
      );
    // apiKey carries no account identity in the pinned protocol. Provenance is
    // the prebound key explicitly submitted above, never the observed payer alone.
  }
}
