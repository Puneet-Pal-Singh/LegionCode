import { Check, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type {
  HarnessSetupRequest,
  HarnessStatusRequest,
} from "@repo/platform-protocol";
import { ProviderIcon } from "../provider/ProviderIcon.js";
import {
  HarnessConnectionSetup,
  harnessControlClass,
  type ConnectionChoice,
  type HarnessConnectionLoader,
  type HarnessConnectionPlacement,
} from "./HarnessConnectionSetup.js";
import {
  harnessCatalog,
  type CatalogEntry,
} from "./providerConnectionCatalog.js";

const steps = ["Provider", "Identity", "Configuration"] as const;
type Step = (typeof steps)[number];

interface Props {
  location: string;
  placement: HarnessConnectionPlacement;
  codexSetupAvailable: boolean;
  installed: readonly CatalogEntry["kind"][];
  scope: HarnessStatusRequest | null;
  loadConnections?: HarnessConnectionLoader;
  refresh: number;
  locked: boolean;
  submitting: boolean;
  unconfirmed: boolean;
  onClose: () => void;
  onOpenDetails: (entry: CatalogEntry) => void;
  onSave: (
    intent: Pick<HarnessSetupRequest, "harness" | "connectionId">,
  ) => void;
}

const primaryButtonClass =
  "rounded-md bg-[var(--lc-color-accent)] px-3 py-1.5 font-medium text-black hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--lc-color-accent)] disabled:opacity-50";

export function AddProviderConnectionDialog({
  location,
  placement,
  codexSetupAvailable,
  installed,
  scope,
  loadConnections,
  refresh,
  locked,
  submitting,
  unconfirmed,
  onClose,
  onOpenDetails,
  onSave,
}: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const stepTitleRef = useRef<HTMLHeadingElement>(null);
  const title = useId();
  const [step, setStep] = useState<Step>("Provider");
  const [entry, setEntry] = useState<CatalogEntry>(harnessCatalog[0]);
  const [account, setAccount] = useState<ConnectionChoice | null>(null);
  const canChooseAccount =
    loadConnections && scope && entry.kind !== "gemini" && entry.kind !== "pi";
  const isCodexOnMac = codexSetupAvailable && entry.kind === "codex";
  const stepIndex = steps.indexOf(step);

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => {
      dialog?.close();
    };
  }, []);

  useEffect(() => {
    stepTitleRef.current?.focus({ preventScroll: true });
  }, [step]);

  function close() {
    dialogRef.current?.close();
    onClose();
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={title}
      className="fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[min(38rem,calc(100vw-2rem))] overflow-y-auto rounded-xl border ui-muted-divider bg-[var(--lc-color-surface-elevated)] text-zinc-100 shadow-2xl backdrop:bg-black/70"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <header className="border-b ui-muted-divider px-5 py-4">
        <div className="flex items-center justify-between gap-3">
          <h2 id={title} className="text-lg font-semibold">
            Add provider connection
          </h2>
          <button
            type="button"
            aria-label="Close"
            className={harnessControlClass}
            onClick={close}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>
        <ol
          aria-label="Setup progress"
          className="mt-4 grid grid-cols-3 gap-2 text-xs"
        >
          {steps.map((name, index) => (
            <li
              key={name}
              aria-current={index === stepIndex ? "step" : undefined}
              className={`flex min-w-0 items-center gap-1.5 border-b-2 pb-2 ${index === stepIndex ? "border-[var(--lc-color-accent)] font-semibold" : "border-transparent text-zinc-400"}`}
            >
              {index < stepIndex ? (
                <Check size={13} aria-hidden="true" />
              ) : (
                <span aria-hidden="true">{index + 1}</span>
              )}
              {name}
            </li>
          ))}
        </ol>
      </header>

      <div className="grid gap-4 px-5 py-4 text-sm">
        <h3
          ref={stepTitleRef}
          tabIndex={-1}
          className="font-medium focus:outline-none"
        >
          {step}
        </h3>
        {step === "Provider" ? (
          <div className="grid grid-cols-1 gap-2 min-[480px]:grid-cols-2">
            {harnessCatalog.map((item) => (
              <button
                key={item.kind}
                type="button"
                aria-pressed={entry.kind === item.kind}
                onClick={() => {
                  setEntry(item);
                  setAccount(null);
                }}
                className="flex items-center gap-2 rounded-lg border ui-muted-divider px-3 py-2 text-left hover:bg-white/5 aria-pressed:border-[var(--lc-color-accent)] aria-pressed:bg-white/5 focus-visible:outline-2 focus-visible:outline-[var(--lc-color-accent)]"
              >
                <ProviderIcon providerId={item.icon} />
                <span className="min-w-0 flex-1">{item.label}</span>
                {installed.includes(item.kind) ? (
                  <span className="text-xs text-zinc-400">Installed</span>
                ) : null}
              </button>
            ))}
          </div>
        ) : null}

        {step === "Identity" && canChooseAccount ? (
          <HarnessConnectionSetup
            key={entry.kind}
            harness={entry.kind}
            scope={scope}
            placement={placement}
            loadConnections={loadConnections}
            refresh={refresh}
            active
            locked={locked}
            onConfigure={(choice) => {
              setAccount(choice);
              setStep("Configuration");
            }}
          />
        ) : null}

        {step === "Identity" && !canChooseAccount ? (
          <div className="grid gap-2">
            <p className="font-medium">{entry.label}</p>
            {isCodexOnMac ? (
              <p className="text-zinc-400">
                Sign in with ChatGPT in the standalone Codex CLI. Codex details
                can check the account on this Mac.
              </p>
            ) : (
              <p className="text-zinc-400">
                Subscription sign-in for this harness is unavailable in this
                environment.
              </p>
            )}
          </div>
        ) : null}

        {step === "Configuration" ? (
          <>
            <dl className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)] gap-x-3 gap-y-3 rounded-lg border ui-muted-divider p-3">
              <dt className="text-zinc-400">Provider</dt>
              <dd className="break-words text-right">{entry.label}</dd>
              <dt className="text-zinc-400">Environment</dt>
              <dd className="break-words text-right">{location}</dd>
              {account ? (
                <>
                  <dt className="text-zinc-400">Account</dt>
                  <dd className="break-words text-right">{account.label}</dd>
                  <dt className="text-zinc-400">Instance ID</dt>
                  <dd className="text-right">Assigned when saved</dd>
                </>
              ) : null}
              {isCodexOnMac ? (
                <>
                  <dt className="text-zinc-400">Standalone binary checked</dt>
                  <dd className="break-all text-right">
                    <code>~/.local/bin/codex</code>
                  </dd>
                  <dt className="text-zinc-400">Runtime configuration</dt>
                  <dd className="text-right">Managed by Codex</dd>
                </>
              ) : null}
            </dl>
            {unconfirmed ? (
              <p role="alert" className="text-zinc-300">
                Saving was unconfirmed. Retry to recover the same request.
              </p>
            ) : null}
          </>
        ) : null}
      </div>

      <footer className="flex flex-wrap items-center justify-end gap-2 border-t ui-muted-divider px-5 py-4">
        <button type="button" className={harnessControlClass} onClick={close}>
          Cancel
        </button>
        {step !== "Provider" ? (
          <button
            type="button"
            className={harnessControlClass}
            disabled={locked}
            onClick={() =>
              setStep(step === "Configuration" ? "Identity" : "Provider")
            }
          >
            Back
          </button>
        ) : null}
        {step === "Provider" || (step === "Identity" && !canChooseAccount) ? (
          <button
            type="button"
            className={primaryButtonClass}
            onClick={() =>
              setStep(step === "Provider" ? "Identity" : "Configuration")
            }
          >
            Continue
          </button>
        ) : null}
        {step === "Configuration" ? (
          <button
            type="button"
            className={primaryButtonClass}
            disabled={submitting}
            onClick={() => {
              if (account)
                onSave({
                  harness: account.harness,
                  connectionId: account.connectionId,
                });
              else {
                dialogRef.current?.close();
                onOpenDetails(entry);
              }
            }}
          >
            {account
              ? submitting
                ? "Saving…"
                : unconfirmed
                  ? "Retry save"
                  : "Save connection"
              : "View setup"}
          </button>
        ) : null}
      </footer>
    </dialog>
  );
}
