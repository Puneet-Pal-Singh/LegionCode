import {
  codexPinnedRuntimePlatforms,
  codexPinnedRuntimeVersion,
} from "@repo/harness-codex/settings";
import { useId, useState } from "react";
import type { DesktopCodexRuntimePreparation, DesktopCodexRuntimeStatus } from "../../shared/desktop-api";

function runtimeMessage(status: DesktopCodexRuntimeStatus): string {
  if (status.state === "not_prepared") return "Prepare the pinned runtime first.";
  if (status.state === "unsupported") return "This Mac has no verified runtime for this build.";
  if (status.state !== "observed") return "Couldn’t check the prepared runtime.";
  switch (status.account) {
    case "chatgpt":
      return "The prepared runtime recognizes your ChatGPT sign-in.";
    case "api_key":
      return "The prepared runtime sees an API key. Use Codex CLI to sign in with ChatGPT.";
    case "signed_out":
      return "Codex is signed out. Run codex login in Terminal, then check again.";
    case "unavailable":
      return "The prepared runtime couldn’t identify the Codex account.";
  }
}

function modelMessage(status: DesktopCodexRuntimeStatus): string | null {
  if (status.state !== "observed") return null;
  if (status.models.state === "unavailable") return "The bundled Codex catalog is unavailable.";
  const { count, defaultModel, hasMore } = status.models;
  if (count === 0) return "The bundled Codex catalog lists no models.";
  const models = count === 1 && !hasMore ? "model" : "models";
  const total = hasMore ? `${count}+` : count;
  return `The bundled Codex catalog lists ${total} ${models}.${defaultModel ? ` The default model is ${defaultModel}.` : ""}`;
}

export function DesktopCodexOnboarding({ arch }: { arch: string }) {
  const title = useId();
  const [status, setStatus] = useState<DesktopCodexRuntimeStatus | "checking" | null>(null);
  const [preparation, setPreparation] = useState<DesktopCodexRuntimePreparation | "preparing" | null>(null);
  const hasRuntimePin = codexPinnedRuntimePlatforms.some((platform) => platform === `darwin-${arch}`);
  const busy = status === "checking" || preparation === "preparing";
  const inventoryMessage = status && status !== "checking" ? modelMessage(status) : null;

  async function checkRuntime() {
    setStatus("checking");
    try {
      setStatus(await window.desktop.getCodexRuntimeStatus());
    } catch {
      setStatus({ state: "unavailable" });
    }
  }

  async function prepareRuntime() {
    setPreparation("preparing");
    setStatus(null);
    try {
      const result = await window.desktop.prepareCodexRuntime();
      setPreparation(result);
      if (result.state === "prepared" || result.state === "already_present") {
        await checkRuntime();
      }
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
      {hasRuntimePin ? (
        <>
          <p>Use the ChatGPT account you signed in to with <code>codex login</code> in Terminal.</p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              className="rounded-md border border-[var(--lc-color-border-subtle)] px-3 py-1.5 font-medium disabled:opacity-50"
              onClick={() => void prepareRuntime()}
            >
              Prepare Codex {codexPinnedRuntimeVersion}
            </button>
            <button
              type="button"
              disabled={busy}
              className="rounded-md border border-[var(--lc-color-border-subtle)] px-3 py-1.5 font-medium disabled:opacity-50"
              onClick={() => void checkRuntime()}
            >
              Check prepared runtime
            </button>
          </div>
          <div role="status" className="grid gap-1 text-xs text-[var(--lc-color-text-secondary)]">
            {preparation && (
              <p>{preparation === "preparing" ? "Downloading and verifying Codex…"
                : preparation.state === "prepared" || preparation.state === "already_present"
                  ? `Codex ${preparation.version} is prepared.`
                  : "The pinned Codex runtime could not be prepared."}</p>
            )}
            {status && <p>{status === "checking" ? "Checking the prepared runtime…" : runtimeMessage(status)}</p>}
            {inventoryMessage && <p>{inventoryMessage}</p>}
          </div>
        </>
      ) : (
        <p>This Mac has no verified Codex runtime for this build.</p>
      )}
      <p className="text-xs text-[var(--lc-color-text-secondary)]">
        Codex execution in LegionCode is unavailable in this build.
      </p>
    </section>
  );
}
