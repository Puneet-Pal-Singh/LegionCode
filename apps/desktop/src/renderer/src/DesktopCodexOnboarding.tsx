import {
  codexPinnedRuntimePlatforms,
  codexPinnedRuntimeVersion,
} from "@repo/harness-codex/settings";
import { ChevronDown, CircleCheck, RefreshCw } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type {
  DesktopCodexRuntimePreparation,
  DesktopCodexSignInStatus,
} from "../../shared/desktop-api";

type RuntimePreparation = DesktopCodexRuntimePreparation | "preparing" | null;

const buttonClass =
  "inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-md border ui-muted-divider px-2.5 py-1 text-xs font-medium text-zinc-300 hover:bg-white/5 hover:text-zinc-100 focus-visible:outline-2 focus-visible:outline-[var(--lc-color-accent)] disabled:opacity-50";

function accountStatus(status: DesktopCodexSignInStatus | null): string {
  switch (status?.state) {
    case "chatgpt":
      return "Signed in with ChatGPT";
    case "api_key":
      return "Signed in with an API key";
    case "signed_out":
      return "Signed out";
    case "not_found":
      return "Standalone CLI not found";
    case "unavailable":
      return "Sign-in could not be verified";
    default:
      return "Check the account used by the CLI";
  }
}

function runtimeStatus(preparation: RuntimePreparation): string {
  if (preparation === "preparing") return "Preparing…";
  switch (preparation?.state) {
    case "prepared":
    case "already_present":
      return `Verified · v${preparation.version}`;
    case "unsupported":
      return "Unavailable on this Mac";
    case "unavailable":
      return "Preparation failed";
    default:
      return `v${codexPinnedRuntimeVersion}`;
  }
}

export function DesktopCodexOnboarding({
  arch,
  instanceId,
}: {
  arch: string;
  instanceId?: string;
}) {
  const accountTitle = useId();
  const runtimeTitle = useId();
  const [status, setStatus] = useState<DesktopCodexSignInStatus | null>(null);
  const [checking, setChecking] = useState(Boolean(instanceId));
  const [preparation, setPreparation] = useState<RuntimePreparation>(null);
  const pending = useRef<symbol | null>(null);
  const preparing = preparation === "preparing";
  const hasRuntimePin = codexPinnedRuntimePlatforms.some(
    (platform) => platform === `darwin-${arch}`,
  );

  const checkSignIn = useCallback(async () => {
    if (pending.current) return;
    const request = Symbol();
    pending.current = request;
    setChecking(true);
    try {
      const result = await window.desktop.credential({
        operation: "codex-sign-in-status",
      });
      if (pending.current === request) {
        setStatus(
          "codexSignIn" in result
            ? result.codexSignIn
            : { state: "unavailable" },
        );
      }
    } catch {
      if (pending.current === request) setStatus({ state: "unavailable" });
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setChecking(false);
      }
    }
  }, []);

  useEffect(() => {
    setStatus(null);
    setChecking(Boolean(instanceId));
    if (instanceId) void checkSignIn();
    return () => {
      pending.current = null;
    };
  }, [instanceId, checkSignIn]);

  async function prepareRuntime() {
    setPreparation("preparing");
    try {
      setPreparation(await window.desktop.prepareCodexRuntime());
    } catch {
      setPreparation({ state: "unavailable" });
    }
  }

  return (
    <div className="text-sm">
      <section
        aria-labelledby={accountTitle}
        className="px-4 py-4 sm:px-6 sm:py-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="grid gap-1">
            <h4 id={accountTitle} className="text-sm font-medium">
              Account
            </h4>
            <p
              role="status"
              className="flex items-center gap-1.5 text-xs text-zinc-400"
            >
              {!checking && status?.state === "chatgpt" ? (
                <CircleCheck
                  size={14}
                  aria-hidden="true"
                  className="text-emerald-300"
                />
              ) : null}
              {checking ? "Checking sign-in…" : accountStatus(status)}
            </p>
          </div>
          <button
            type="button"
            disabled={checking}
            className={buttonClass}
            onClick={() => void checkSignIn()}
          >
            <RefreshCw size={12} aria-hidden="true" />
            {status || instanceId ? "Recheck" : "Check sign-in"}
          </button>
        </div>
        {!checking && status?.state !== "chatgpt" ? (
          <details className="group mt-3 text-xs text-zinc-400">
            <summary className="flex cursor-pointer list-none items-center gap-1.5 hover:text-zinc-200">
              <ChevronDown
                size={13}
                aria-hidden="true"
                className="group-open:rotate-180"
              />
              Sign in using Codex CLI
            </summary>
            <p className="pt-2">
              Run{" "}
              <code className="text-zinc-200">~/.local/bin/codex login</code> in
              Terminal, then recheck.
            </p>
          </details>
        ) : null}
      </section>

      <section
        aria-labelledby={runtimeTitle}
        className="border-t ui-muted-divider px-4 py-4 sm:px-6 sm:py-5"
      >
        <h4 id={runtimeTitle} className="text-sm font-medium">
          Runtime
        </h4>
        <dl className="mt-2 space-y-2">
          <DetailRow label="Workspace execution">
            Unavailable in this build
          </DetailRow>
          {hasRuntimePin ? (
            <DetailRow label="Managed runtime">
              <span role="status">{runtimeStatus(preparation)}</span>
              <button
                type="button"
                className={buttonClass}
                disabled={preparing}
                onClick={() => void prepareRuntime()}
              >
                Prepare
              </button>
            </DetailRow>
          ) : null}
        </dl>
      </section>

      <details className="group border-t ui-muted-divider">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-xs text-zinc-400 hover:text-zinc-200 sm:px-6">
          Advanced
          <ChevronDown
            size={14}
            aria-hidden="true"
            className="group-open:rotate-180"
          />
        </summary>
        <dl className="grid gap-2 px-4 pb-4 sm:px-6">
          <DetailRow label="Standalone binary">
            <code className="break-all">~/.local/bin/codex</code>
          </DetailRow>
          {status && "version" in status ? (
            <DetailRow label="Standalone version">
              <code>{status.version}</code>
            </DetailRow>
          ) : null}
          {instanceId ? (
            <DetailRow label="Instance ID">
              <code className="break-all">{instanceId}</code>
            </DetailRow>
          ) : null}
        </dl>
      </details>
    </div>
  );
}

function DetailRow({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs">
      <dt className="text-zinc-300">{label}</dt>
      <dd className="flex min-w-0 flex-wrap items-center gap-2 text-zinc-400">
        {children}
      </dd>
    </div>
  );
}
