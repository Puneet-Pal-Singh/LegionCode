import {
  codexPinnedRuntimePlatforms,
  codexPinnedRuntimeVersion,
} from "@repo/harness-codex/settings";
import { useId, useState } from "react";
import type { DesktopCodexRuntimePreparation, DesktopCodexSignInStatus } from "../../shared/desktop-api";

const routes = [
  { id: "existing", label: "Use an existing Codex login" },
  { id: "browser", label: "Sign in with ChatGPT using the CLI" },
] as const;

type SignInCheck = DesktopCodexSignInStatus | { state: "idle" | "checking" };

function signInMessage(status: SignInCheck): string {
  switch (status.state) {
    case "checking":
      return "Checking Codex sign-in…";
    case "chatgpt":
      return `Codex ${status.version} is signed in with ChatGPT.`;
    case "api_key":
      return `Codex ${status.version} is signed in with an API key. Choose Sign in with ChatGPT to use a subscription.`;
    case "signed_out":
      return `Codex ${status.version} is signed out. Choose Sign in with ChatGPT to continue.`;
    case "not_found":
      return "The standalone Codex CLI wasn’t found. Install it from OpenAI, then check again.";
    case "unavailable":
      return "Couldn’t verify the Codex CLI. Check your OpenAI installation and try again.";
    default:
      return "";
  }
}

export function DesktopCodexOnboarding({ arch }: { arch: string }) {
  const title = useId();
  const routeGroup = useId();
  const [route, setRoute] = useState<(typeof routes)[number]["id"]>("existing");
  const [status, setStatus] = useState<SignInCheck>({ state: "idle" });
  const [preparation, setPreparation] = useState<DesktopCodexRuntimePreparation | "preparing" | null>(null);
  const checking = status.state === "checking";
  const hasRuntimePin = codexPinnedRuntimePlatforms.some((platform) => platform === `darwin-${arch}`);
  const versionMismatch = "version" in status && status.version !== codexPinnedRuntimeVersion;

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
    <section
      aria-labelledby={title}
      className="mb-4 grid gap-3 rounded-lg border border-[var(--lc-color-border-subtle)] bg-[var(--lc-color-surface)] p-4 text-sm"
    >
      <header className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 id={title} className="text-base font-semibold">Codex</h3>
        <span className="text-xs text-[var(--lc-color-text-secondary)]">This Mac</span>
      </header>
      <fieldset className="grid gap-2">
        <legend className="mb-2 font-medium">Sign-in method</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {routes.map(({ id, label }) => (
            <label
              key={id}
              className="flex cursor-pointer items-center gap-2 rounded-md border border-[var(--lc-color-border-subtle)] px-3 py-2 has-[:checked]:border-[var(--lc-color-accent)]"
            >
              <input
                type="radio"
                name={routeGroup}
                checked={route === id}
                onChange={() => setRoute(id)}
              />
              {label}
            </label>
          ))}
        </div>
      </fieldset>
      {route === "browser" ? (
        <p>
          Run <code className="rounded border border-[var(--lc-color-border-subtle)] px-1.5 py-0.5 font-mono">~/.local/bin/codex login</code>{" "}
          in Terminal and finish in your browser. Return here to check sign-in.
        </p>
      ) : (
        <p>Check the default account already signed in to the standalone Codex CLI on this Mac.</p>
      )}
      <button
        type="button"
        disabled={checking}
        className="justify-self-start rounded-md border border-[var(--lc-color-border-subtle)] px-3 py-1.5 font-medium disabled:opacity-50"
        onClick={() => void checkSignIn()}
      >
        Check Codex sign-in
      </button>
      <div role="status" aria-live="polite" className="grid gap-1">
        <p>{signInMessage(status)}</p>
        {hasRuntimePin ? (
          <p className="text-xs text-[var(--lc-color-text-secondary)]">
            {versionMismatch
              ? `The detected CLI version differs from this build’s Codex CLI ${codexPinnedRuntimeVersion} pin.`
              : `This build uses the Codex CLI ${codexPinnedRuntimeVersion} runtime pin.`}
          </p>
        ) : (
          <p className="text-xs text-[var(--lc-color-text-secondary)]">
            This build has no verified Codex CLI version for this app’s architecture.
          </p>
        )}
      </div>
      {hasRuntimePin && (
        <div className="grid gap-1 border-t border-[var(--lc-color-border-subtle)] pt-3">
          <button
            type="button"
            disabled={preparation === "preparing"}
            className="justify-self-start rounded-md border border-[var(--lc-color-border-subtle)] px-3 py-1.5 font-medium disabled:opacity-50"
            onClick={() => void prepareRuntime()}
          >
            Prepare Codex {codexPinnedRuntimeVersion}
          </button>
          <p role="status" className="text-xs text-[var(--lc-color-text-secondary)]">
            {preparation === "preparing" ? "Downloading and verifying the Codex runtime…"
              : preparation?.state === "prepared" ? `Codex ${preparation.version} is prepared for LegionCode.`
              : preparation?.state === "already_present" ? `The Codex ${preparation.version} runtime is already present.`
              : preparation ? "The pinned Codex runtime could not be prepared."
              : "Downloads the pinned runtime to LegionCode’s storage."}
          </p>
        </div>
      )}
      <p className="text-xs text-[var(--lc-color-text-secondary)]">
        Codex execution in LegionCode is unavailable in this build.
      </p>
    </section>
  );
}
