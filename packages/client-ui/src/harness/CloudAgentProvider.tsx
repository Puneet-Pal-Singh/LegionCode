import { createContext, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import type { HarnessConnectionSettingsClient } from "./HarnessConnectionSettings.js";
import type { ComposerHandoff } from "./composerHandoff.js";
import { useDevicePreference } from "../settings/devicePreferences.js";
import type { HandoffMessage, AppServerClient } from "@legioncode/sdk";
import { WorkspaceScopeIdSchema, type HarnessStatusRequest, type HarnessInstanceStatus } from "@repo/platform-protocol";
import { PickerModal } from "../workspace/PickerModal.js";
import { WorkspaceDialogFrame } from "../workspace/WorkspaceDialogFrame.js";
import { ProviderIcon } from "../provider/ProviderIcon.js";
import { ParallelCloudReview } from "./ParallelCloudReview.js";
import { CloudAgentDraft, type DraftTarget } from "./CloudAgentDraft.js";
import { loadHarnessModels, matchesScope } from "./HarnessConnectionDetails.js";
import { handoffStyles } from "./HandoffPreview.js";
import { harnessLabels } from "./HarnessConnectionSetup.js";
import { TeamHost, TeamSession } from "./team/TeamSession.js";
import { WriterHost, type WriterNavigation } from "./team/WriterNavigation.js";
import { harnessCatalog } from "./providerConnectionCatalog.js";

type OpenDraft = (source: ComposerHandoff | undefined, history: readonly HandoffMessage[], manage?: () => void) => void;
export const OpenCloudDraft = createContext<OpenDraft | null>(null);


// The popup belongs to the hosted account and workspace. Changing either
// drops the draft and any late results without remounting the conversation.
export function CloudAgentProvider({ client, workspaceId, sessionId, localDraft, writers, children }: {
  writers?: WriterNavigation;
  client: AppServerClient | null;
  workspaceId?: string | null;
  sessionId?: string | null;
  localDraft?: { identity: string; project: string };
  children: ReactNode;
}) {
  const identity = localDraft?.identity;
  const owner = useMemo(() => {
    const id = WorkspaceScopeIdSchema.safeParse(workspaceId);
    return client?.generateHarnessText && id.success
      ? { client, sessionId, identity, workspaceId: id.data, generate: client.generateHarnessText } : null;
  }, [client, workspaceId, sessionId, identity]);
  const team = useMemo(() => owner?.sessionId && owner.client.readHarnessTeam && owner.client.commandHarnessTeam
    ? new TeamSession({ client: owner.client, sessionId: owner.sessionId, workspaceId: owner.workspaceId })
    : null, [owner]);
  useEffect(() => team?.connect(), [team]);
  const [dialog, setDialog] = useState<{
    owner: NonNullable<typeof owner>; source?: ComposerHandoff; history: readonly HandoffMessage[]; manage?: () => void;
  }>();
  const open = useCallback<OpenDraft>((source, history, manage) => {
    if (owner) setDialog({ owner, source, history, manage });
  }, [owner]);
  useEffect(() => {
    setDialog(current => current?.owner === owner ? current : undefined);
  }, [owner]);

  return <OpenCloudDraft.Provider value={owner ? open : null}>
    <TeamHost.Provider value={team}>
      <WriterHost.Provider value={team && writers ? writers : null}>{children}</WriterHost.Provider>
    </TeamHost.Provider>
    {owner && dialog?.owner === owner && (
      <CloudAgentSession {...owner}
        localReview={localDraft && !owner.sessionId ? { client: owner.client, project: localDraft.project } : undefined}
        initialize={owner.client.initialize} source={dialog.source} initialHistory={dialog.history} manage={dialog.manage} close={() => setDialog(undefined)} />
    )}
  </OpenCloudDraft.Provider>;
}

export function CloudAgentSession({ client, workspaceId, source, initialHistory, generate, localReview, manage, close, initialTarget, initialize }: {
  client: HarnessConnectionSettingsClient;
  localReview?: { client: AppServerClient; project: string };
  initialTarget?: DraftTarget;
  initialize?: AppServerClient["initialize"];
  workspaceId: HarnessInstanceStatus["workspaceId"];
  source?: ComposerHandoff;
  initialHistory: readonly HandoffMessage[];
  generate: NonNullable<AppServerClient["generateHarnessText"]>;
  manage?: () => void;
  close: () => void;
}) {
  const title = useId();
  const preferred = useDevicePreference("preferredHarness");
  const [history, setHistory] = useState(initialHistory);
  const [text, setText] = useState(source?.text ?? "");
  const [scope, setScope] = useState<HarnessStatusRequest>();
  const [parallel, setParallel] = useState(false);
  const [accounts, setAccounts] = useState<HarnessInstanceStatus[]>();
  const [loading, setLoading] = useState<string>();
  const [error, setError] = useState("");
  const [target, setTarget] = useState<DraftTarget | undefined>(initialTarget);
  const [busy, setBusy] = useState(false);
  const checking = useRef(false);

  useEffect(() => {
    if (target) return;
    let active = true;
    setScope(undefined);
    setAccounts(undefined);
    setError("");
    void (async () => {
      const handshake = await initialize?.();
      if (!active) return;
      const environmentId = initialTarget?.scope.environmentId ?? (handshake?.environment === "hosted" && handshake.environmentId);
      if (!environmentId) throw new Error("Hosted scope required");
      const scope = { workspaceId, environmentId };
      if (active) setScope(scope);
      const { instances } = await client.getHarnessStatus(scope);
      if (instances.some(item => !matchesScope(scope, item))) throw new Error("Agent scope changed");
      if (active) setAccounts(instances.filter(item => item.accountLabel && item.connectionId &&
        item.state !== "reauthentication_required"));
    })().catch(() => {
      if (active) setError("Could not load agents for this workspace. Check your account and try again.");
    });
    return () => { active = false; };
  }, [client, workspaceId, initialTarget, initialize, target]);

  async function choose(instance: HarnessInstanceStatus) {
    const { workspaceId, environmentId, connectionId, instanceId, harness, accountLabel } = instance;
    if (!connectionId || checking.current) return;
    checking.current = true;
    setLoading(instanceId);
    setError("");
    try {
      const scope = { workspaceId, environmentId, instanceId, connectionId };
      const result = await loadHarnessModels(client, scope);
      if (!result.accountRevision || !result.models.length || result.availability !== "available") throw new Error("No models available");
      setTarget({ kind: harness, agent: harnessLabels[harness], label: harnessLabels[harness] + " · " + accountLabel,
        scope, accountRevision: result.accountRevision, models: result.models });
    } catch {
      setError("Could not load models for this account. Check the connection or try another agent.");
    } finally {
      checking.current = false;
      setLoading(undefined);
    }
  }

  const styles = handoffStyles(!initialTarget);
  const content = <>
        {!initialTarget && <h2 className="text-lg font-semibold" id={title}>Cloud agents</h2>}
        {initialTarget && !target && <button type="button" className="justify-self-start underline" onClick={close}>Back to connections</button>}
        {parallel && localReview && scope && source ? (
          <ParallelCloudReview {...localReview} scope={scope} initialPrompt={text} history={history} source={source}
            back={() => setParallel(false)} close={close} />
        ) : target ? (
          <CloudAgentDraft dialog={!initialTarget} target={target} generate={generate} repositoryClient={client}
            initialPrompt={text} initialHistory={history} onBusy={setBusy} onClose={initialTarget && close}
            onTransfer={(next, prompt) => { setHistory(next); setText(prompt); setTarget(undefined); }}
            onReturn={source && (proposal => {
              if (!source.append(proposal)) return false;
              close();
              return true;
            })} />
        ) : (
          <>
            {localReview && source && scope && <button type="button" className={styles.button}
              disabled={Boolean(loading)} onClick={() => setParallel(true)}>
              Parallel text review · {localReview.project}
            </button>}
            {!accounts && !error && <p role="status">Loading saved accounts…</p>}
            {accounts && <p className={styles.muted}>{accounts.length
              ? "Choose an account to load its models. You can review the text from your composer before sending."
              : "Connect Codex, Claude Code, OpenCode or Antigravity in this workspace to start a draft."}</p>}
            {accounts?.slice().sort((a, b) => Number(b.harness === preferred) - Number(a.harness === preferred)).map(item => (
              <button key={item.instanceId} type="button" disabled={Boolean(loading)} onClick={() => void choose(item)}
                className={styles.button + " flex min-w-0 items-center gap-3 text-left" + (initialTarget ? " hover:bg-white/5" : "")}>
                <ProviderIcon providerId={harnessCatalog.find(entry => entry.kind === item.harness)?.icon ?? "harness"} />
                <span className="grid min-w-0 gap-1 py-2">
                  <span className="font-medium">{harnessLabels[item.harness]}</span>
                  <span className={"break-words text-xs " + styles.muted}>{item.accountLabel}</span>
                </span>
                {loading === item.instanceId && <span role="status" className="ml-auto">Loading models…</span>}
              </button>
            ))}
            {error && <p role="alert">{error}</p>}
            {manage && <button type="button" className="justify-self-start underline" onClick={() => {
              close();
              manage();
            }}>Manage connections</button>}
          </>
        )}
  </>;
  if (initialTarget) return <div className="grid gap-3">{content}</div>;
  return <PickerModal layer="dialog">
    <WorkspaceDialogFrame labelledBy={title} onClose={close} closeDisabled={busy}>
      <div className="grid min-h-0 gap-4 overflow-y-auto p-5 text-sm sm:p-6">{content}</div>
    </WorkspaceDialogFrame>
  </PickerModal>;
}
