import { cloudEnvironmentLimits } from "@repo/platform-protocol";
import { isSetupPrompt, reviewPrompt } from "@legioncode/sdk/cloud-skills";
import { InspectionContext, useDescription } from "./useCloudDescription.js";
import { EnvironmentDialog } from "./EnvironmentDialog.js";
import { EnvironmentList } from "./EnvironmentList.js";
import { beginAutomaticSetup, pendingSetup, takeSetup, canRetrySetup } from "./automaticSetup.js";
import { publishEnvironment } from "./publishEnvironment.js";
import { defaultEnvironmentAccess } from "./EnvironmentAccess.js";
import { createPortal } from "react-dom";
import { EnvironmentTabContext, useLiveSetup } from "./EnvironmentTabContext.js";
import { useContext, useLayoutEffect, useEffect, useRef, useState } from "react";
import { ArrowLeft, Check, ChevronRight, Cloud, LoaderCircle, Maximize2, Minimize2, Plus, Settings, X } from "lucide-react";
import { AppServerClientError, type AppServerClient, type HostedWorkspaceConfiguration } from "@legioncode/sdk";
import type { CloudEnvironmentChange, CloudEnvironmentDefinition } from "@repo/platform-protocol";
import { CloudSetupActions, SetupPanelStatus, SetupProgress } from "./CloudSetupActions.js";
import { matchSetupChat, nextEnvironmentName, resolveSetupTarget, setupSuggestion, type SetupMessage, type SetupChat } from "./cloudEnvironmentSetup.js";
import { PRIMARY_BUTTON as primary, SECONDARY_BUTTON as secondary } from "../actionStyles.js";
import { CloudEnvironmentEditor, repoName } from "./CloudEnvironmentEditor.js";

/** Match the published snapshot that cloudDestination will pin on submission. */
export function publishedEnvironmentName(config: HostedWorkspaceConfiguration) {
  const { catalog, repository } = config;
  const repoId = repository.providerRepoId;
  if (!catalog || !repoId) return undefined;
  const id = catalog.defaults?.[repoId];
  if (!id) return "Default environment";
  const entry = catalog.environments.find(item => item.id === id);
  return entry?.snapshot?.repositories[0]?.id === repoId ? entry.published?.name : undefined;
}

export type EnvironmentProject = {
  client: Pick<AppServerClient, "readHostedWorkspaceConfiguration" | "updateHostedWorkspaceConfiguration"> &
    Partial<Pick<AppServerClient, "inspectCheckout" | "listRepositories" | "listHostedWorkspaces" | "selectHostedWorkspace">>;
  workspaceId: string;
  scopeKey: string;
  sessionTitle?: string | null;
  terminal?: { turnId: string; outcome: "completed" | "failed" | "stopped" } | null;
  openSetup?: (chat: SetupChat) => Promise<void>;
};
type Composer = { messages?: readonly SetupMessage[]; input: string; onChange: (input: string) => void; disabled?: boolean };
export type EnvironmentControls = { project: EnvironmentProject; composer?: Composer };
export type EnvironmentGuard = { current: ((proceed: () => void) => void) | null };
export type EnvironmentTabOptions = {
  initial?: { create?: boolean; pin?: { sessionId: string; snapshotId: string }; setupId?: string; setupChat?: boolean; name?: string; useProjectDefault: boolean;
    proposal?: { revision: string | null; fields: NonNullable<ReturnType<typeof setupSuggestion>> } };
  leaveGuard: EnvironmentGuard;
};
type Props = EnvironmentControls & {
  tab?: EnvironmentTabOptions;
  settingsGuard?: EnvironmentGuard;
  choicesOnly?: boolean;
  onChanged?: () => void;
  onDialogOpen?: () => void;
  menu?: (name: string) => void;
  onLabel?: (name: string, config?: HostedWorkspaceConfiguration) => void;
};
type Editor = { writes?: { key: string; value: string }[]; id?: string; initial: CloudEnvironmentDefinition; draft: CloudEnvironmentDefinition };

export function CloudEnvironments(props: Props) {
  if (props.composer && !props.menu) {
    const first = props.composer.messages?.find(message => message.role === "user")?.content ?? props.composer.input;
    if (!isSetupPrompt(first)) return null;
  }
  return <Catalog key={JSON.stringify([props.project.scopeKey, props.project.workspaceId])} {...props} />;
}

function Catalog({ project, settingsGuard, composer, menu, tab, choicesOnly, onChanged, onLabel, onDialogOpen }: Props) {
  const environmentTab = useContext(EnvironmentTabContext);
  const labelRef = useRef(onLabel);
  labelRef.current = onLabel;
  const [expanded, setExpanded] = useState(false);
  const [manage, setManage] = useState(false);
  const [picking, setPicking] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const [config, setConfig] = useState<HostedWorkspaceConfiguration>();
  const [editor, setEditor] = useState<Editor>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  const [publishingSince, setPublishingSince] = useState<number>();
  const [operation, setOperation] = useState<CloudEnvironmentChange["action"]>();
  const opener = useRef(project.openSetup);
  useEffect(() => {
    opener.current = project.openSetup;
    return () => { opener.current = undefined; };
  }, [project.openSetup]);
  const [attempt, setAttempt] = useState(0);
  const setupRevision = composer && !menu ? environmentTab?.revision : undefined;
  const { client, workspaceId } = project;
  const inSettings = !tab && !menu && !composer;
  const settingsEditor = Boolean(inSettings && editor && !picking);
  const modal = !tab && !settingsEditor && Boolean(editor || manage);
  const initial = useRef(tab?.initial);
  const live = tab?.initial?.setupChat && tab.initial.setupId === environmentTab?.setup?.id
    ? environmentTab?.setup : undefined;
  const liveConfig = live?.config;
  const [pin, setPin] = useState(tab?.initial?.pin);
  useLayoutEffect(() => {
    if (!modal || dialog.current?.open) return;
    onDialogOpen?.();
    dialog.current?.showModal();
  }, [modal, onDialogOpen]);
  useEffect(() => {
    let active = true;
    if (!liveConfig || initial.current) setError("");
    const source = liveConfig ? Promise.resolve(liveConfig)
      : client.readHostedWorkspaceConfiguration({ workspaceId, includeEnvironments: true });
    void source.then(result => {
      if (!active) return;
      if (result.workspaceId !== workspaceId || !result.catalog || !result.repository.providerRepoId) setError("Cloud environments are unavailable for this project.");
      else {
        if (liveConfig && !initial.current) {
          const saved = result.catalog.environments.find(item => item.id === tab?.initial?.setupId);
          if (!saved || dirty || saving || editor?.id !== saved.id) return;
          setEditor({ id: saved.id, initial: saved.draft, draft: saved.draft });
        }
        setConfig(result);
        const target = initial.current;
        if (!target) return;
        initial.current = undefined;
        if (target.create && result.catalog.environments.length < cloudEnvironmentLimits.environments) {
          create();
          return;
        }
        const repoId = result.repository.providerRepoId;
        const id = target.setupId ?? (target.useProjectDefault ? result.catalog.defaults?.[repoId] : undefined);
        const matches = result.catalog.environments.filter(item => id ? item.id === id :
          target.name && item.published?.name === target.name && item.published.repositories[0]?.id === repoId);
        const item = matches.length === 1 ? matches[0] : undefined;
        const proposal = target.proposal;
        if (proposal && (!item || item.draft.repositories[0]?.id !== repoId || proposal.revision !== result.catalog.revision)) {
          setError("The environment changed. Review the latest draft before applying setup suggestions.");
          return;
        }
        if (item) {
          setEditor({ id: item.id, initial: item.draft, draft: proposal ? { ...item.draft, ...proposal.fields } : item.draft });
          if (proposal) setNotice("Review the proposed setup. Changes are unsaved.");
        }
      }
    }, () => { if (active) setError("Couldn’t load environments. Check your Cloud connection."); });
    return () => { active = false; };
  }, [client, workspaceId, attempt, setupRevision, liveConfig]);
  const catalog = config?.catalog;
  const full = catalog && catalog.environments.length >= cloudEnvironmentLimits.environments;
  const current = config?.repository.providerRepoId ? {
    id: config.repository.providerRepoId, name: config.repository.name, owner: config.repository.owner,
  } : undefined;
  const entry = catalog?.environments.find(item => item.id === editor?.id);
  const [updated, setUpdated] = useState(false);
  const dirty = Boolean(editor && (editor.writes?.length || JSON.stringify(editor.initial) !== JSON.stringify(editor.draft)));
  const suggestion = entry && !dirty && entry.draft.repositories.some(repo => repo.id === current?.id) ? setupSuggestion(composer?.messages, entry.draft) : undefined;
  const [discard, setDiscard] = useState<() => void>();
  const [applying, setApplying] = useState(false);
  const leave = (proceed: () => void) => {
    if (saving) return;
    if (dirty) setDiscard(() => proceed);
    else proceed();
  };
  const guard = tab?.leaveGuard ?? settingsGuard;
  useLayoutEffect(() => {
    if (!guard) return;
    guard.current = leave;
    return () => { guard.current = null; };
  });
  const dismiss = () => leave(() => {
    setPicking(false); setEditor(undefined); setManage(false); setError(""); setNotice(""); menu?.("");
  });
  const openEditor = (draft: CloudEnvironmentDefinition, id?: string) => {
    setUpdated(false); setError(""); setNotice(""); setPicking(!id); setEditor({ initial: draft, draft, id });
  };
  const supports = (definition: CloudEnvironmentDefinition) => definition.repositories[0]?.id === current?.id;
  const sidebar = Boolean(editor && (tab || !picking));
  const inspection = useContext(InspectionContext);
  const description = useDescription(composer && !menu ? inspection?.inspect : undefined);
  const checkout = description?.data;
  const match = config && checkout && (checkout.setupEnvironmentId || !checkout.name)
    ? matchSetupChat(config, checkout, environmentTab?.project.sessionTitle ?? "") : undefined;
  const setup = match?.matches ? match.entry : undefined;
  const panel = environmentTab?.panel;
  const editingSetup = Boolean(setup && panel?.id === setup.id && environmentTab?.project.workspaceId === workspaceId);
  const canSave = Boolean(editor?.draft.name.trim() && editor.draft.repositories.length && !saving && !live?.phase);
  const sessionId = composer && !menu ? inspection?.sessionId : undefined;
  const automatic = pendingSetup(sessionId);
  const terminal = environmentTab?.project.terminal;
  useLiveSetup(environmentTab, project, sessionId, setup?.id, config,
    operation, checkout?.snapshotId, checkout?.revisions, publishingSince, automatic);
  useEffect(() => {
    const messages = composer?.messages;
    if (!automatic || !sessionId || !setup || !catalog || !checkout || !messages ||
        saving || !terminal || terminal.turnId !== inspection?.turnId) return;
    if (terminal.outcome === "completed" && (composer?.disabled || inspection.preview ||
        messages.at(-1)?.role !== "assistant")) return;
    const draft = takeSetup(sessionId, workspaceId, catalog.revision, setup.id, setup.draft, checkout, messages, terminal.outcome);
    if (!draft || setup.published || (editingSetup && (panel?.dirty || panel?.operation))) {
      setError("Setup paused. Review the repository choices and the agent’s findings before continuing.");
      return;
    }
    void save({ action: "save", id: setup.id, draft, revision: catalog.revision }, "automatic");
  });
  async function save(change: CloudEnvironmentChange, mode: "publish" | "setup" | "draft" | "automatic" | "retry" = "publish") {
    if (!config || saving) return;
    setOperation(change.action); setSaving(true); setError(""); setNotice("");
    let step = change.action;
    try {
      if (change.action === "save" && (mode === "publish" || mode === "automatic")) {
        setPublishingSince(Date.now());
        const result = await publishEnvironment(project, config, change, mode === "automatic" || dirty, (action, next, id) => {
          step = action;
          setOperation(action);
          setConfig(next);
          const saved = next.catalog!.environments.find(item => item.id === id)!;
          if (editor) openEditor(saved.draft, id);
        }, mode === "automatic" ? checkout?.revisions : undefined);
        setConfig(result.config);
        if (editor) openEditor(result.item.draft, result.item.id);
        setUpdated(true);
        if (mode !== "automatic" && !setupPanel && !composer) setNotice("Updated " + result.item.published!.name + " for future chats");
        onChanged?.();
        if (composer && !menu) environmentTab?.refresh();
        return;
      }
      const result = await client.updateHostedWorkspaceConfiguration({
        workspaceId, expectedVersion: config.version, patch: { environmentChange: change },
      });
      if (!result.catalog) throw new Error("Missing catalog");
      setConfig(result);
      onChanged?.();
      const start = async (id: string, draft: CloudEnvironmentDefinition) => {
        if (!opener.current || !result.catalog) return;
        setOperation("setup");
        const target = await resolveSetupTarget(client, result, workspaceId, draft.repositories[0]!);
        if (!opener.current) return;
        const sessionId = crypto.randomUUID();
        const auto = change.action === "save" && (!change.id || mode === "retry");
        await client.updateHostedWorkspaceConfiguration({
          workspaceId: target.workspaceId, expectedVersion: target.config.version,
          patch: { environmentChange: { action: "setup", sessionId, id, revision: result.catalog.revision, ...(auto && { automatic: true as const }) } },
        });
        if (!opener.current) return;
        const prompt = auto
          ? beginAutomaticSetup(sessionId, target.workspaceId, id, result.catalog.revision)
          : reviewPrompt;
        await opener.current({ workspaceId: target.workspaceId, selection: target.selection, sessionId, title: "Set up " + draft.name, prompt,
          repository: repoName(draft.repositories[0]!) });
        setPicking(false); setEditor(undefined); setManage(false); menu?.("");
      };
      if (change.action === "save") {
        const updated = change.id ? result.catalog.environments.find(item => item.id === change.id)
          : result.catalog.environments.find(item => !catalog?.environments.some(previous => previous.id === item.id));
        if (!updated) throw new Error("Missing draft");
        if (mode === "draft") {
          openEditor(updated.draft, updated.id);
          setNotice("Draft saved. Publish when you’re ready to use it in new chats.");
          return;
        }
        try { await start(updated.id, updated.draft); }
        catch {
          openEditor(updated.draft, updated.id);
          setError("Draft saved. Check repository access and choose Continue setup in Environments.");
        }
      } else if (change.action === "apply") {
        if (entry?.snapshot) setPin({ sessionId: change.sessionId, snapshotId: entry.snapshot.id });
        setNotice("Applied to this chat. The next checkout will use this publication.");
      } else if (change.action === "select") {
        const name = result.catalog.environments.find(item => item.id === change.id)?.published?.name;
        if (menu) menu(name ?? "Default environment");
        else setNotice((name ?? "Default environment") + " selected for new chats.");
      } else {
        setEditor(undefined);
        if (menu || composer) setManage(true);
        setNotice("Environment deleted.");
      }
    } catch (reason) {
      // Saving and preparing a new draft may have committed before publish failed.
      // Reload the owner of the shared catalog without discarding the editor error.
      if (tab?.initial?.setupChat && (step === "build" || step === "publish")) onChanged?.();
      const server = reason instanceof AppServerClientError ? reason.serverError : undefined;
      setError(server && (server.code === "conflict" || server.code === "forbidden" ||
          ("operationCode" in server && server.operationCode?.startsWith("GITHUB_"))) ? server.message :
        step === "build" ? "Draft saved. Installation or verification failed. Review the install script and retry setup." :
        mode === "automatic" && step === "save" ? "Couldn’t confirm the setup plan for this revision. Reload and retry setup." :
        step === "publish" ? "Couldn’t confirm publication. Reload to check the saved version." :
        reason instanceof AppServerClientError && reason.code === "transport" && change.action === "save" && change.draft.access
          ? "Couldn’t confirm access settings. Check your connection and Desktop version, then reload to verify before retrying."
          : "Couldn’t confirm the change. Check repository access and reload to review the saved version.");
    } finally { setSaving(false); setOperation(undefined); setPublishingSince(undefined); }
  }
  const selected = current && catalog?.defaults?.[current.id];
  useEffect(() => {
    if (config) {
      const name = publishedEnvironmentName(config);
      labelRef.current?.(name ?? "Environment unavailable", name ? config : undefined);
    } else if (error) labelRef.current?.("Environment unavailable");
  }, [error, config]);
  const create = () => openEditor({ name: "", repositories: [], installScript: "", startInstructions: "",
    access: defaultEnvironmentAccess });
  const openFromMenu = (target: NonNullable<EnvironmentTabOptions["initial"]>, fallback: () => void) => {
    if (menu && environmentTab?.project.workspaceId === workspaceId && environmentTab.open(target)) {
      menu("");
      return;
    }
    fallback();
  };
  const select = (id: string | null) => {
    if (!catalog) return;
    // Entering Cloud with the existing default is navigation, so it needs no write.
    if (menu && id === (selected ?? null)) {
      menu(catalog.environments.find(item => item.id === id)?.published?.name ?? "Default environment");
      return;
    }
    void save({ action: "select", id, revision: catalog.revision });
  };
  const status = <>
    {notice && <p role="status" className="mb-3 rounded-xl bg-emerald-400/10 p-3 text-emerald-200">{notice}</p>}
    {error && <p role="alert" className="my-2 text-rose-300">{error} <button type="button" className="underline" onClick={() => {
      const previous = tab?.initial;
      if (previous?.setupChat && live) {
        leave(() => {
          setError("");
          setEditor(undefined);
          initial.current = { ...previous, proposal: undefined };
          environmentTab?.refresh();
        });
        return;
      }
      leave(() => { if (menu && !choicesOnly) setManage(true); setEditor(undefined); setConfig(undefined); setAttempt(n => n + 1); });
    }}>Reload</button></p>}
    {!catalog && !error && <p role="status" className="p-3 text-zinc-400">Loading environments…</p>}
  </>;
  const list = catalog && current && <EnvironmentList catalog={catalog} currentId={current.id} busy={saving}
    create={create} edit={item => openEditor(item.draft, item.id)} select={select}
    resume={project.openSetup && !composer?.disabled ? item => void save({ action: "save", id: item.id, draft: item.draft, revision: catalog.revision }, "setup") : undefined}
    remove={item => void save({ action: "delete", id: item.id, revision: catalog.revision })} />;
  const setupPanel = tab?.initial?.setupChat;
  const panelPublication = setupPanel ? publishingSince ?? live?.publishingSince : undefined;
  const compact = Boolean(tab && entry?.published && !tab.initial?.proposal && !setupPanel);
  const saveEditor = (mode: "publish" | "draft") => {
    if (editor && catalog) void save({ action: "save", draft: editor.draft, id: editor.id, secretWrites: editor.writes, revision: catalog.revision }, mode);
  };
  // A setup chat and its editor share one publish action, including pending edits.
  const setPanel = environmentTab?.setPanel;
  const publish = environmentTab?.publish;
  const panelId = tab && entry?.id;
  useLayoutEffect(() => {
    if (!setPanel || !panelId) return;
    setPanel({ scope: project.scopeKey, id: panelId, dirty, failed: !!error, operation, publishingSince });
    return () => setPanel(undefined);
  }, [setPanel, panelId, project.scopeKey, dirty, error, operation, publishingSince]);
  useLayoutEffect(() => {
    if (!publish || !panelId) return;
    publish.current = () => {
      if (canSave) saveEditor("publish");
      else if (!saving) setError("Enter an environment name and select at least one repository.");
    };
    return () => { publish.current = null; };
  });
  const menuItem = "ui-popover-item min-h-9 gap-2 disabled:opacity-50";
  const contents = <>
      {discard && <EnvironmentDialog title="Discard unsaved changes?" danger action="Discard changes" width={420}
        close={() => setDiscard(undefined)} save={() => { setDiscard(undefined); discard(); }}>
        Changes to {editor?.draft.name || "this environment"} since the last save will be lost.
      </EnvironmentDialog>}
      {!sidebar && status}
      {saving && !editor && <SetupProgress operation={operation} />}
      {catalog && current && (editor ? <>
        <div className={sidebar && !settingsEditor ? "min-h-0 flex-1 overflow-auto p-5" : undefined}>
        <fieldset disabled={saving || !!live?.phase} inert={panelPublication !== undefined}
          className="min-w-0 space-y-4 disabled:[&_button]:opacity-50 disabled:[&_input]:opacity-50 disabled:[&_textarea]:opacity-50">
          {!picking && suggestion && <button type="button" className={secondary} onClick={() => {
            setEditor({ ...editor, draft: { ...editor.draft, ...suggestion } });
            setNotice("Review the proposed script and instructions before saving.");
          }}>Load suggestion from chat</button>}
          {picking && !entry && !project.openSetup && <p role="alert">Open a connected Cloud project to start setup.</p>}
          {!picking && !composer && !settingsEditor && !tab?.initial?.setupChat && !compact && <button type="button" className="float-right rounded-lg p-1.5 hover:bg-white/10"
            aria-label="Back to environments" onClick={() => {
              leave(() => { if (menu) setManage(true); setEditor(undefined); setNotice(""); setError(""); });
            }}><ArrowLeft size={16}/></button>}
          <CloudEnvironmentEditor embedded={compact} branch={config.selectedBranch} draft={editor.draft} current={current} picking={picking} listRepositories={client.listRepositories}
            writes={editor.writes} change={(draft, writes = editor.writes) => { setEditor({ ...editor, draft, writes }); setUpdated(false); setNotice(""); setError(""); }} />
        </fieldset>
        </div>
        <div className={settingsEditor ? "sticky bottom-0 z-10 mt-5 border-t border-white/10 bg-[var(--pane)] py-5" :
          sidebar ? "max-h-[40%] shrink-0 overflow-y-auto border-t border-white/10 p-3" : "mt-5"}>
        {sidebar && status}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {panelPublication === undefined && (saving || live?.phase) && <SetupProgress operation={operation ?? live?.phase} />}
          {picking ? <>
            <span className="mr-auto text-zinc-400">{editor.draft.repositories.length || "None"} selected</span>
            <button type="button" className={secondary} disabled={saving} onClick={dismiss}>Cancel</button>
            <button type="button" className={primary} disabled={saving || !editor.draft.repositories.length || (!entry && !project.openSetup)} onClick={() => {
              const name = nextEnvironmentName(editor.draft.repositories[0]!.name, catalog);
              void save({ action: "save", draft: { ...editor.draft, name }, revision: catalog.revision }, "setup");
            }}>Set up and publish</button>
          </> : settingsEditor ? <>
            <span className="mr-auto text-zinc-400">{!entry || dirty ? "Unsaved changes" : "All changes saved"}</span>
            {entry && !dirty && (entry.prepared || !entry.snapshot || JSON.stringify(entry.published) !== JSON.stringify(entry.draft)) &&
              <button type="button" disabled={!canSave} className={secondary} onClick={() => saveEditor("publish")}>Save and publish</button>}
            <button type="button" className={primary} disabled={!canSave || Boolean(entry && !dirty)}
              onClick={() => saveEditor("draft")}>Save</button>
          </> : <>
            <span className="mr-auto text-zinc-400">
              {setupPanel ? <SetupPanelStatus failed={!!error} entry={entry} dirty={dirty} publishingSince={panelPublication} busy={saving || !!live?.phase} />
                : updated && !dirty ? "No pending edits" : entry ? "Started from " + editor.initial.name : "Private"}
            </span>
            {!setupPanel && (!updated || dirty) && <button type="button" className={secondary} disabled={!canSave}
              title="Build, verify and publish for future chats"
              onClick={() => saveEditor("publish")}>
              {entry ? "Update environment" : "Publish environment"}
            </button>}
            {tab && entry && <button type="button" className={primary}
              disabled={Boolean(!pin || saving || live?.phase || dirty || !!entry.prepared || !!error || !entry.snapshot || !entry.published || !supports(entry.published) || pin.snapshotId === entry.snapshot.id ||
                JSON.stringify(entry.published) !== JSON.stringify(entry.draft))}
              onClick={() => setApplying(true)}>Apply to this chat</button>}
            {applying && entry && pin && <EnvironmentDialog title="Apply to this chat?" action="Apply" width={420}
              close={() => setApplying(false)} save={() => {
                setApplying(false);
                void save({ action: "apply", id: entry.id, revision: catalog.revision, ...pin });
              }}>
              Use <strong>{entry.published?.name}</strong> on the next checkout. A running task keeps its current environment.
            </EnvironmentDialog>}
            {setupPanel && <button type="button" className={primary} disabled={!dirty || !canSave}
              title={panelPublication === undefined ? "Save draft settings without running the installer" : undefined}
              onClick={() => saveEditor("draft")}>
              {panelPublication === undefined ? "Save for future chats" : <><LoaderCircle aria-hidden size={14} className="animate-spin"/>Publishing…</>}
            </button>}
          </>}
        </div>
        </div>
      </> : list)}
  </>;
  if (settingsEditor && editor) return <section className="relative mx-auto w-full max-w-[768px] space-y-6 text-sm text-zinc-100">
    <div className="flex items-center gap-3">
      <button type="button" autoFocus className="text-zinc-400 hover:text-white" onClick={dismiss}>Environments</button>
      <ChevronRight size={14}/><span className="truncate">{editor.draft.name}</span>
    </div>
    {contents}
  </section>;
  if (tab && !modal) return <div className="flex h-full min-h-0 flex-col text-[length:var(--lc-text-body)] text-zinc-100">
    {editor ? contents : <div className="min-h-0 flex-1 overflow-y-auto p-4">{contents}</div>}
  </div>;
  return <>
    {menu ? <div role="menu" aria-label="Cloud environments" className="text-sm">
      {!modal && status}
      {catalog && <>
        <button type="button" role="menuitemradio" aria-checked={!selected} className={menuItem} disabled={saving}
          onClick={() => select(null)}><Cloud size={16} />Default environment{!selected && <Check size={15} className="ml-auto" />}</button>
        {catalog.environments.map(item => {
          const def = item.published ?? item.draft;
          const usable = item.snapshot && supports(def);
          if (choicesOnly && (!usable || !item.published)) return null;
          return <button type="button" key={item.id} role="menuitemradio" aria-checked={selected === item.id} className={menuItem} disabled={saving}
            onClick={() => usable ? select(item.id) :
              openFromMenu({ setupId: item.id, useProjectDefault: false }, () => openEditor(item.draft, item.id))}>
            <Cloud size={16} className="shrink-0" /><span className="truncate">{def.name}</span>
            {!choicesOnly && <span className="truncate text-zinc-400">{def.repositories[0]?.name} {def.repositories.length > 1 && "+" + (def.repositories.length - 1)}{!item.snapshot && " · Draft"}</span>}
            {selected === item.id && <Check size={15} className="ml-auto" />}
          </button>;
        })}
        {!choicesOnly && <>
        <div role="separator" className="my-1 border-t border-white/10" />
        <button type="button" role="menuitem" disabled={saving || full} className={menuItem}
          onClick={() => openFromMenu({ create: true, useProjectDefault: false }, create)}>
          <Plus size={16} />{full ? "Environment limit reached (" + cloudEnvironmentLimits.environments + ")" : "Create environment"}
        </button>
        <button type="button" role="menuitem" disabled={saving} className={menuItem} onClick={() => openFromMenu({ useProjectDefault: false }, () => setManage(true))}><Settings size={16} />Manage environments</button>
        </>}
      </>}
    </div> : composer && setup ? <>{!modal && status}
      <CloudSetupActions key={setup.id} entry={setup} messages={composer.messages}
      operation={operation ?? (automatic ? "inspect" : editingSetup ? panel?.operation : undefined)}
      panelOpen={editingSetup && environmentTab?.visible}
      publishingSince={publishingSince ?? (editingSetup ? panel?.publishingSince : undefined)}
      failed={!!error || (editingSetup && panel?.failed)} dirty={editingSetup && panel?.dirty} disabled={composer.disabled || saving}
      retry={catalog && project.openSetup && !(editingSetup && panel?.dirty) && !setup.published && canRetrySetup(setup.draft, composer.messages)
        ? () => void save({ action: "save", id: setup.id, draft: setup.draft, revision: catalog.revision }, "retry")
        : undefined}
      publish={() => {
        if (editingSetup && environmentTab?.publish.current) environmentTab.publish.current();
        else if (catalog) void save({ action: "save", id: setup.id, draft: setup.draft, revision: catalog.revision });
      }} edit={draft => {
        if (environmentTab && environmentTab.project.workspaceId === workspaceId && catalog) {
          const proposal = draft !== setup.draft && setupSuggestion(composer.messages, setup.draft);
          const fields = proposal && { ...proposal, installScript: draft.installScript, startInstructions: draft.startInstructions };
          const sessionId = inspection?.sessionId;
          const pin = sessionId && checkout?.snapshotId ? { sessionId, snapshotId: checkout.snapshotId } : undefined;
          if (environmentTab.open({ setupChat: true, setupId: setup.id, pin, useProjectDefault: false,
            ...(fields && { proposal: { revision: catalog.revision, fields } }) })) return;
          if (editingSetup) return;
        }
        if (automatic || operation) {
          setError("The environment sidebar is unavailable. Setup is still running.");
          return;
        }
        setPicking(false); setNotice(""); setError("");
        setEditor({ id: setup.id, initial: setup.draft, draft });
      }} /></> : composer ? <>
        {status}
        {description?.failed && <p role="alert" className="text-sm text-rose-300">Couldn’t verify the setup checkout. Open Environment settings to retry.</p>}
        {match && !match.matches && <p role="alert">The repositories changed. Continue setup from Environments.</p>}
      </>
      : tab ? null : <div className="mx-auto w-full max-w-[768px]">
          <header className="mb-12 mt-5">
            <h3 className="text-[24px] font-normal leading-tight tracking-tight">LegionCode Cloud</h3>
            <p className="mt-2 text-[14px] text-zinc-400">Set up the repositories, tools, and settings LegionCode uses in cloud chats.</p>
          </header>
          {!modal && status}
          {!modal && saving && <SetupProgress operation={operation} />}
          {list}
        </div>}
    {modal && createPortal(<dialog ref={dialog} onCancel={e => { e.preventDefault(); dismiss(); }} onKeyDown={e => e.stopPropagation()}
      aria-label={picking ? "Create a cloud environment" : "Cloud environments"} className={sidebar
        ? "fixed inset-y-0 left-auto right-0 m-0 flex h-full max-h-full max-w-full flex-col border-l border-white/10 bg-[var(--lc-color-surface)] text-sm text-zinc-100 shadow-2xl backdrop:bg-black/60"
        : "fixed inset-0 m-auto max-h-[90dvh] w-[min(480px,94vw)] overflow-auto ui-surface-modal p-5"}
      style={sidebar ? { width: expanded ? "100%" : "min(628px,100%)" } : undefined}>
      <div className={sidebar ? "flex items-center gap-2 border-b border-white/10 px-5 py-3" : picking ? "flex h-3 items-start justify-end" : "mb-3 flex items-center justify-between"}>
        <h2 className="mr-auto text-lg font-medium">{sidebar ? "Cloud environment" : picking && editor ? "" : "Cloud environments"}</h2>
        {sidebar && <button type="button" className="rounded-lg p-1.5 hover:bg-white/10" aria-label={expanded ? "Collapse environment" : "Expand environment"}
          onClick={() => setExpanded(!expanded)}>{expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}</button>}
        <button type="button" className="rounded-lg p-1.5 hover:bg-white/10" disabled={saving} aria-label="Close environments" onClick={dismiss}><X size={18} /></button>
      </div>
      {contents}
    </dialog>, document.body)}
  </>;
}
