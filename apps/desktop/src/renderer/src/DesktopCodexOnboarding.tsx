import {
  codexPinnedRuntimePlatforms,
  codexPinnedRuntimeVersion,
} from "@repo/harness-codex/settings";
import { useId, useState } from "react";
import type {
  DesktopCodexRuntimePreparation,
  DesktopCodexSignInStatus,
} from "../../shared/desktop-api";

type SignInCheck = DesktopCodexSignInStatus | { state: "idle" | "checking" };
type RuntimePreparation = DesktopCodexRuntimePreparation | "preparing" | null;

const actionClass =
  "shrink-0 rounded-md border ui-muted-divider px-3 py-1.5 font-medium transition hover:bg-zinc-800/70 disabled:opacity-50";

function signInMessage(status: SignInCheck): string {
  switch (status.state) {
    case "idle":
      return "Check the account used by the standalone Codex CLI on this Mac.";
    case "checking":
      return "Checking Codex sign-in…";
    case "chatgpt":
      return "Signed in with ChatGPT.";
    case "api_key":
      return "Signed in with an API key. Use the CLI to sign in with ChatGPT for subscription access.";
    case "signed_out":
      return "Signed out.";
    case "not_found":
      return "Install the standalone Codex CLI from OpenAI to check sign-in.";
    case "unavailable":
      return "Couldn’t verify the standalone Codex CLI. Check the installation and try again.";
  }
}

function runtimeMessage(preparation: RuntimePreparation): string {
  if (preparation === "preparing") return "Downloading and verifying the Codex runtime…";
  switch (preparation?.state) {
    case "prepared":
      return `Codex ${preparation.version} is prepared for LegionCode.`;
    case "already_present":
      return `Codex ${preparation.version} is already present and verified.`;
    case "unsupported":
      return "This app build cannot prepare the Codex runtime on this Mac.";
    case "unavailable":
      return "Couldn’t prepare the Codex runtime. Try again.";
    default:
      return "Verifies the runtime in LegionCode’s storage and downloads it if needed.";
  }
}

export function DesktopCodexOnboarding({ arch }: { arch: string }) {
  const accountTitle = useId();
  const runtimeTitle = useId();
  const [status, setStatus] = useState<SignInCheck>({ state: "idle" });
  const [preparation, setPreparation] = useState<RuntimePreparation>(null);
  const checking = status.state === "checking";
  const preparing = preparation === "preparing";
  const hasRuntimePin = codexPinnedRuntimePlatforms.some((platform) => platform === `darwin-${arch}`);

  async function checkSignIn() {
    setStatus({ state: "checking" });
    try {
      const result = await window.desktop.credential({ operation: "codex-sign-in-status" });
      setStatus("codexSignIn" in result ? result.codexSignIn : { state: "unavailable" });
    } catch {
      setStatus({ state: "unavailable" });
    }
  }

  async function prepareRuntime() {
    setPreparation("preparing");
    try {
      setPreparation(await window.desktop.prepareCodexRuntime());
    } catch {
      setPreparation({ state: "unavailable" });
    }
  }

  return (
    <div className="divide-y divide-[var(--lc-color-border-subtle)] text-sm">
      <section aria-labelledby={accountTitle} className="grid gap-3 pb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="grid gap-1">
            <h3 id={accountTitle} className="font-semibold">Account</h3>
            <p role="status" className="text-zinc-400">{signInMessage(status)}</p>
            {"version" in status ? (
              <p className="text-xs text-zinc-400">
                Standalone CLI <span className="font-mono">{status.version}</span>
              </p>
            ) : null}
          </div>
          <button type="button" disabled={checking} className={actionClass} onClick={() => void checkSignIn()}>
            Check sign-in
          </button>
        </div>
        <details className="rounded-md border ui-muted-divider">
          <summary className="cursor-pointer px-3 py-2 font-medium">Sign in with ChatGPT using the CLI</summary>
          <p className="px-3 pb-3 text-zinc-400">
            In Terminal, run <code className="font-mono text-zinc-200">~/.local/bin/codex login</code> and finish in
            your browser. Then check sign-in here.
          </p>
        </details>
      </section>

      <section aria-labelledby={runtimeTitle} className="grid gap-2 pt-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="grid gap-1">
            <h3 id={runtimeTitle} className="flex flex-wrap items-baseline gap-x-2 font-semibold">
              Runtime
              {hasRuntimePin ? <span className="font-mono text-xs font-normal text-zinc-400">{codexPinnedRuntimeVersion}</span> : null}
            </h3>
            <p role="status" className="text-zinc-400">
              {hasRuntimePin ? runtimeMessage(preparation) : "This build has no verified Codex runtime for this Mac."}
            </p>
          </div>
          {hasRuntimePin ? (
            <button type="button" disabled={preparing} className={actionClass} onClick={() => void prepareRuntime()}>
              Prepare runtime
            </button>
          ) : null}
        </div>
        <p className="text-xs text-zinc-400">Running Codex inside LegionCode is unavailable in this build.</p>
      </section>
    </div>
  );
}
