import { Check, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type {
  HarnessInstanceStatus,
  HarnessSetupRequest,
  HarnessStatusRequest,
} from "@repo/platform-protocol";
import { ProviderIcon } from "../provider/ProviderIcon.js";
import {
  HarnessConnectionSetup,
  type ConnectionChoice,
  type HarnessConnectionLoader,
  type HarnessConnectionPlacement,
} from "./HarnessConnectionSetup.js";
import {
  harnessCatalog,
  type CatalogEntry,
} from "./providerConnectionCatalog.js";

import type {
  LocalCodexConnection,
  LocalCodexSignIn,
} from "./LocalCodexConnection.js";

const steps = ["Agent", "Identity", "Configuration"] as const;
type Step = (typeof steps)[number];

interface Props {
  initialAgent?: CatalogEntry;
  location: string;
  placement: HarnessConnectionPlacement;
  localCodex?: LocalCodexConnection;
  onLocalSaved: (instance: HarnessInstanceStatus) => void;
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
  "min-h-9 rounded-lg bg-zinc-100 px-4 py-2 font-medium text-zinc-950 hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80 disabled:opacity-50";
const secondaryButtonClass =
  "min-h-9 rounded-lg border ui-muted-divider px-4 py-2 font-medium hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80 disabled:opacity-50";

export function AddProviderConnectionDialog({
  initialAgent,
  location,
  placement,
  localCodex,
  onLocalSaved,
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
  const [step, setStep] = useState<Step>(initialAgent ? "Identity" : "Agent");
  const [entry, setEntry] = useState<CatalogEntry>(initialAgent ?? harnessCatalog[0]);
  const [signIn, setSignIn] = useState<LocalCodexSignIn | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [savingLocal, setSavingLocal] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [savedInstance, setSavedInstance] =
    useState<HarnessInstanceStatus | null>(null);
  const [account, setAccount] = useState<ConnectionChoice | null>(null);
  const canChooseAccount =
    loadConnections && scope && entry.kind !== "gemini" && entry.kind !== "pi";
  const codex = entry.kind === "codex" ? localCodex : undefined;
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
    if (savingLocal) return;
    dialogRef.current?.close();
    onClose();
  }

  async function verifyCodex(login = false) {
    if (!codex || verifying) return;
    setVerifying(true);
    setLocalError(null);
    try {
      if (login) await codex.signIn?.();
      setSignIn(await codex.verify());
    } catch {
      setSignIn({ state: "unavailable" });
    } finally {
      setVerifying(false);
    }
  }

  async function saveCodex() {
    if (!codex?.save || savingLocal || signIn?.state !== "chatgpt") return;
    setSavingLocal(true);
    setLocalError(null);
    try {
      const result = await codex.save();
      if (result.state === "saved") {
        setSavedInstance(result.instance);
        onLocalSaved(result.instance);
      } else if (result.state === "sign_in_required") {
        setSignIn(result.signIn);
        setLocalError(
          "Codex sign-in changed. Verify the ChatGPT session before saving.",
        );
        setStep("Identity");
      } else {
        setLocalError(
          result.state === "workspace_changed"
            ? "The workspace changed. Reopen this setup for the current workspace."
            : "The connection could not be saved. Try again.",
        );
      }
    } catch {
      setLocalError(
        "Saving could not be confirmed. Try again to recover the same instance.",
      );
    } finally {
      setSavingLocal(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={title}
      className="fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[min(48rem,calc(100vw-2rem))] overflow-y-auto rounded-xl border ui-muted-divider bg-[#0b0b0b] text-zinc-100 shadow-2xl backdrop:bg-black/75 backdrop:backdrop-blur-sm"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <header className="border-b ui-muted-divider px-5 py-5 sm:px-7 sm:py-6">
        <div className="flex items-center justify-between gap-3">
          <h2 id={title} className="text-xl font-semibold tracking-tight">
            Connect agent
          </h2>
          <button
            type="button"
            aria-label="Close"
            className="rounded-lg p-2 text-zinc-400 hover:bg-white/5 hover:text-zinc-100 focus-visible:outline-2 focus-visible:outline-white/80"
            onClick={close}
            disabled={savingLocal}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>
        <ol
          aria-label="Setup progress"
          className="mt-5 grid grid-cols-3 gap-1 rounded-xl border ui-muted-divider bg-white/[0.03] p-1.5 text-sm"
        >
          {steps.map((name, index) => (
            <li
              key={name}
              aria-current={index === stepIndex ? "step" : undefined}
              className={`flex min-w-0 items-center gap-2 rounded-lg px-2 py-2 sm:px-3 ${index === stepIndex ? "bg-white/10 font-semibold" : "text-zinc-400"}`}
            >
              {index < stepIndex ? (
                <Check
                  size={14}
                  className="hidden shrink-0 text-zinc-100 min-[420px]:block"
                  aria-hidden="true"
                />
              ) : (
                <span
                  className="hidden size-5 shrink-0 items-center justify-center rounded-full border ui-muted-divider min-[420px]:flex"
                  aria-hidden="true"
                >
                  {index + 1}
                </span>
              )}
              <span className="min-w-0 break-words">{name}</span>
            </li>
          ))}
        </ol>
      </header>

      <div className="grid gap-4 px-5 py-5 text-sm sm:px-7 sm:py-6">
        <h3 ref={stepTitleRef} tabIndex={-1} className="sr-only">
          {step}
        </h3>
        {step === "Agent" ? (
          <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2">
            {harnessCatalog.map((item) => (
              <button
                key={item.kind}
                type="button"
                aria-pressed={entry.kind === item.kind}
                onClick={() => {
                  setEntry(item);
                  setAccount(null);
                }}
                className="flex min-h-14 items-center gap-3 rounded-lg border ui-muted-divider bg-white/[0.025] px-4 py-3 text-left hover:bg-white/5 aria-pressed:border-zinc-200 aria-pressed:bg-white/[0.07] focus-visible:outline-2 focus-visible:outline-white/80"
              >
                <ProviderIcon providerId={item.icon} />
                <span className="min-w-0 flex-1">{item.label}</span>
                {installed.includes(item.kind) ? (
                  <span className="text-sm text-zinc-400">Installed</span>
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

        {step === "Identity" && codex ? (
          <div className="divide-y divide-white/10 rounded-xl border ui-muted-divider bg-white/[0.025]">
            <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-5">
              <div className="flex min-w-0 items-center gap-3">
                <ProviderIcon providerId="openai" />
                <div>
                  <p className="font-medium">ChatGPT subscription</p>
                  <p role="status" className="mt-1 text-zinc-400">
                    {verifying
                      ? "Checking Codex sign-in…"
                      : describeSignIn(signIn)}
                  </p>
                  {signIn && "version" in signIn ? (
                    <p className="mt-1 text-sm text-zinc-400">
                      Codex CLI <code>{signIn.version}</code>
                    </p>
                  ) : null}
                </div>
              </div>
              <button
                type="button"
                className={secondaryButtonClass}
                disabled={verifying}
                onClick={() => void verifyCodex()}
              >
                {signIn ? "Check again" : "Check sign-in"}
              </button>
            </div>
            {signIn?.state !== "chatgpt" ? (
              <div className="px-4 py-4 sm:px-5">
                {codex.signIn ? <button type="button" className={secondaryButtonClass} disabled={verifying} onClick={() => void verifyCodex(true)}>Sign in with ChatGPT</button>
                  : <p>Run <code>{codex.binary ?? "codex"} login</code> in Terminal to sign in.</p>}
              </div>
            ) : null}
            {!codex.save ? (
              <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-5">
                <p className="text-zinc-400">
                  Open a local Git workspace to save this connection.
                </p>
                {codex.chooseWorkspace ? (
                  <button
                    type="button"
                    className={secondaryButtonClass}
                    onClick={() => {
                      close();
                      codex.chooseWorkspace?.();
                    }}
                  >
                    Open folder
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        {step === "Identity" && !canChooseAccount && !codex ? (
          <p className="text-zinc-400">
            Subscription sign-in for {entry.label} is unavailable in this
            environment.
          </p>
        ) : null}

        {step === "Configuration" ? (
          <>
            {savedInstance ? (
              <p
                role="status"
                className="flex items-center gap-2 font-medium text-zinc-100"
              >
                <Check size={16} aria-hidden="true" /> Codex connection saved
              </p>
            ) : null}
            <dl className="divide-y divide-white/10 rounded-xl border ui-muted-divider bg-white/[0.025]">
              <ConfigurationRow label="Agent">
                {entry.label}
              </ConfigurationRow>
              <ConfigurationRow
                label="Environment"
                description={
                  codex ? "Saved for the current local workspace." : undefined
                }
              >
                {location}
              </ConfigurationRow>
              {account || codex ? (
                <ConfigurationRow
                  label="Account"
                  description={
                    codex
                      ? "Uses the ChatGPT session in the standalone Codex CLI."
                      : undefined
                  }
                >
                  {account?.label ?? "Verified ChatGPT sign-in"}
                </ConfigurationRow>
              ) : null}
              {codex ? (
                <ConfigurationRow
                  label="CLI"
                  description="Standalone binary used for the sign-in check."
                >
                  <code>{codex.binary ?? "codex"}</code>
                </ConfigurationRow>
              ) : null}
              {savedInstance ? (
                <ConfigurationRow label="Instance ID">
                  <code className="break-all">{savedInstance.instanceId}</code>
                </ConfigurationRow>
              ) : null}
            </dl>
            {unconfirmed ? (
              <p role="alert" className="text-zinc-300">
                Saving was unconfirmed. Retry to recover the same request.
              </p>
            ) : null}
          </>
        ) : null}
        {localError ? (
          <p role="alert" className="text-amber-200">
            {localError}
          </p>
        ) : null}
      </div>

      <footer className="flex flex-wrap items-center justify-end gap-3 border-t ui-muted-divider px-5 py-4 sm:px-7">
        {!savedInstance ? (
          <button
            type="button"
            className={secondaryButtonClass}
            onClick={close}
            disabled={savingLocal}
          >
            Cancel
          </button>
        ) : null}
        {step !== "Agent" && !savedInstance ? (
          <button
            type="button"
            className={secondaryButtonClass}
            disabled={locked || savingLocal}
            onClick={() => {
              setLocalError(null);
              setStep(step === "Configuration" ? "Identity" : "Agent");
            }}
          >
            Back
          </button>
        ) : null}
        {step === "Agent" ? (
          <button
            type="button"
            className={primaryButtonClass}
            onClick={() => setStep("Identity")}
          >
            Continue
          </button>
        ) : null}
        {step === "Identity" && codex ? (
          <button
            type="button"
            className={primaryButtonClass}
            disabled={verifying || signIn?.state !== "chatgpt" || !codex.save}
            onClick={() => setStep("Configuration")}
          >
            Continue
          </button>
        ) : null}
        {step === "Identity" && !codex && !canChooseAccount ? (
          <button
            type="button"
            className={primaryButtonClass}
            onClick={() => {
              dialogRef.current?.close();
              onOpenDetails(entry);
            }}
          >
            View details
          </button>
        ) : null}
        {step === "Configuration" ? (
          <button
            type="button"
            className={primaryButtonClass}
            disabled={submitting || savingLocal}
            onClick={() => {
              if (savedInstance) close();
              else if (codex) void saveCodex();
              else if (account)
                onSave({
                  harness: account.harness,
                  connectionId: account.connectionId,
                });
            }}
          >
            {savedInstance
              ? "Done"
              : submitting || savingLocal
                ? "Saving…"
                : unconfirmed
                  ? "Retry save"
                  : "Save connection"}
          </button>
        ) : null}
      </footer>
    </dialog>
  );
}

function describeSignIn(signIn: LocalCodexSignIn | null): string {
  switch (signIn?.state) {
    case "chatgpt":
      return "Signed in with ChatGPT.";
    case "api_key":
      return "Codex is using an API key. Switch to ChatGPT in the CLI.";
    case "signed_out":
      return "Codex is signed out.";
    case "not_found":
      return "The standalone Codex CLI was not found.";
    case "unavailable":
      return "Desktop could not verify Codex sign-in.";
    default:
      return "Verify the account currently signed in to Codex on this Mac.";
  }
}

function ConfigurationRow({
  label,
  description,
  children,
}: {
  label: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <div className="grid gap-1.5 px-4 py-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,15rem)] sm:items-center sm:gap-5 sm:px-5">
      <dt>
        <span className="block font-medium">{label}</span>
        {description ? (
          <span className="mt-1 block text-zinc-400">{description}</span>
        ) : null}
      </dt>
      <dd className="min-w-0 break-words text-zinc-300 sm:text-right">
        {children}
      </dd>
    </div>
  );
}
