import { defaultEnvironmentAccess } from "./EnvironmentAccess.js";
import { createPortal } from "react-dom";
import { EnvironmentTabContext } from "./EnvironmentTabContext.js";
import { useContext, useLayoutEffect, useEffect, useRef, useState } from "react";
import { Check, Cloud, Ellipsis, Maximize2, Minimize2, Plus, Settings, X } from "lucide-react";
import { AppServerClientError, type AppServerClient, type HostedWorkspaceConfiguration } from "@legioncode/sdk";
import type { CloudEnvironmentChange, CloudEnvironmentDefinition } from "@repo/platform-protocol";
import { CloudSetupActions, SetupProgress } from "./CloudSetupActions.js";
import { nextEnvironmentName, resolveSetupTarget, setupHeading, setupRequest, setupSuggestion, type SetupMessage, type SetupChat } from "./cloudEnvironmentSetup.js";
import { CloudEnvironmentEditor, field, primary as inlinePrimary, repoName, secondary as inlineSecondary } from "./CloudEnvironmentEditor.js";

export type EnvironmentProject = {
  client: Pick<AppServerClient, "readHostedWorkspaceConfiguration" | "updateHostedWorkspaceConfiguration"> &
    Partial<Pick<AppServerClient, "inspectCheckout" | "listRepositories" | "listHostedWorkspaces" | "selectHostedWorkspace">>;
  workspaceId: string;
  scopeKey: string;
  sessionTitle?: string | null;
  openSetup?: (chat: SetupChat) => Promise<void>;
};
type Composer = { messages?: readonly SetupMessage[]; input: string; onChange: (input: string) => void; disabled?: boolean };
export type EnvironmentControls = { project: EnvironmentProject; composer?: Composer };
export type EnvironmentTabOptions = {
  initial?: { pin?: { sessionId: string; snapshotId: string }; setupId?: string; name?: string; useProjectDefault: boolean;
    proposal?: { revision: string | null; fields: NonNullable<ReturnType<typeof setupSuggestion>> } };
  canClose: { current: (() => boolean) | null };
};
type Props = EnvironmentControls & {
  tab?: EnvironmentTabOptions;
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
    if (!first.startsWith(setupHeading(""))) return null;
  }
  return <Catalog key={JSON.stringify([props.project.scopeKey, props.project.workspaceId])} {...props} />;
}

function Catalog({ project, composer, menu, tab, choicesOnly, onChanged, onLabel, onDialogOpen }: Props) {
  const environmentTab = useContext(EnvironmentTabContext);
  const labelRef = useRef(onLabel);
  labelRef.current = onLabel;
  const [expanded, setExpanded] = useState(false);
  const [manage, setManage] = useState(false);
  const [picking, setPicking] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const [config, setConfig] = useState<HostedWorkspaceConfiguration>();
  const [editor, setEditor] = useState<Editor>();
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  const [operation, setOperation] = useState<CloudEnvironmentChange["action"]>();
  const opener = useRef(project.openSetup);
  useEffect(() => {
    opener.current = project.openSetup;
    return () => { opener.current = undefined; };
  }, [project.openSetup]);
  const [attempt, setAttempt] = useState(0);
  const setupRevision = composer && !menu ? environmentTab?.revision : undefined;
  const { client, workspaceId } = project;
  const modal = !tab && Boolean(editor || manage);
  const initial = useRef(tab?.initial);
  const [pin, setPin] = useState(tab?.initial?.pin);
  useLayoutEffect(() => {
    if (!modal || dialog.current?.open) return;
    onDialogOpen?.();
    dialog.current?.showModal();
  }, [modal, onDialogOpen]);
  useEffect(() => {
    let active = true;
    setError("");
    void client.readHostedWorkspaceConfiguration({ workspaceId, includeEnvironments: true }).then(result => {
      if (!active) return;
      if (!result.catalog || !result.repository.providerRepoId) setError("Cloud environments are unavailable for this project.");
      else {
        setConfig(result);
        const target = initial.current;
        if (!target) return;
        initial.current = undefined;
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
  }, [client, workspaceId, attempt, setupRevision]);
  const catalog = config?.catalog;
  const current = config?.repository.providerRepoId ? {
    id: config.repository.providerRepoId, name: config.repository.name, owner: config.repository.owner,
  } : undefined;
  const entry = catalog?.environments.find(item => item.id === editor?.id);
  const snapshot = entry?.prepared ?? entry?.snapshot;
  const dirty = editor && (editor.writes?.length || JSON.stringify(editor.initial) !== JSON.stringify(editor.draft));
  const suggestion = entry && !dirty && entry.draft.repositories.some(repo => repo.id === current?.id) ? setupSuggestion(composer?.messages, entry.draft) : undefined;
  const discard = () => !saving && (!dirty || window.confirm("Discard unsaved environment changes?"));
  const guard = tab?.canClose;
  useLayoutEffect(() => {
    if (!guard) return;
    guard.current = discard;
    return () => { guard.current = null; };
  });
  const dismiss = () => {
    if (!discard()) return;
    setEditor(undefined); setManage(false); setError(""); setNotice(""); menu?.("");
  };
  const openEditor = (draft: CloudEnvironmentDefinition, id?: string) => {
    setError(""); setNotice(""); setPicking(!id); setEditor({ initial: draft, draft, id });
  };
  const supports = (definition: CloudEnvironmentDefinition) => definition.repositories[0]?.id === current?.id;
  const sidebar = Boolean(editor && !picking);
  const firstPrompt = composer?.messages?.find(message => message.role === "user")?.content ?? composer?.input;
  const setup = catalog?.environments.find(item => supports(item.draft) &&
    firstPrompt?.startsWith(setupHeading(item.draft.name) + "\n"));
  const canSave = Boolean(editor?.draft.name.trim() && editor.draft.repositories.length && !saving);
  async function save(change: CloudEnvironmentChange, setupAfterSave = false) {
    if (!config || saving) return;
    setOperation(change.action); setSaving(true); setError(""); setNotice("");
    try {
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
        await client.updateHostedWorkspaceConfiguration({
          workspaceId: target.workspaceId, expectedVersion: target.config.version,
          patch: { environmentChange: { action: "setup", sessionId, id, revision: result.catalog.revision } },
        });
        if (!opener.current) return;
        await opener.current({ workspaceId: target.workspaceId, selection: target.selection, sessionId, title: "Set up " + draft.name, prompt: setupRequest(draft),
          repository: repoName(draft.repositories[0]!) });
        setEditor(undefined); setManage(false); menu?.("");
      };
      if (change.action === "save") {
        const updated = change.id ? result.catalog.environments.find(item => item.id === change.id)
          : result.catalog.environments.find(item => !catalog?.environments.some(previous => previous.id === item.id));
        if (!updated) throw new Error("Missing draft");
        if (setupAfterSave) {
          setEditor({ initial: updated.draft, draft: updated.draft, id: updated.id });
          try { await start(updated.id, updated.draft); }
          catch {
            setPicking(false);
            setError("Draft saved. Setup could not start. Check repository access and retry Set up in new chat.");
          }
        } else {
          openEditor(updated.draft, updated.id);
          setNotice("Draft saved. Review the installer before building.");
        }
      } else if (change.action === "apply") {
        setPin(undefined);
        setNotice("Applied to this chat. The next checkout will use this publication.");
      } else if (change.action === "select") {
        const name = result.catalog.environments.find(item => item.id === change.id)?.published?.name;
        if (menu) menu(name ?? "Default environment");
        else setNotice((name ?? "Default environment") + " selected for new chats.");
      } else if (change.action === "build" || change.action === "publish") {
        const updated = result.catalog.environments.find(item => item.id === change.id);
        if (!updated) throw new Error("Missing environment");
        openEditor(updated.draft, updated.id);
        setNotice(change.action === "build"
          ? "Restored in a fresh sandbox. Review the verified snapshot before publishing."
          : "Published privately. Existing chats keep their original snapshot.");
      } else {
        setEditor(undefined); setQuery("");
        if (menu || composer) setManage(true);
        setNotice("Environment deleted.");
      }
    } catch (reason) {
      // A publish can commit before the response reaches this client. Never
      // replay the mutation or accept an older publication of the same name.
      if (change.action === "publish" && entry?.id === change.id && entry.prepared) {
        const expected = entry.prepared.id;
        const confirmed = await client.readHostedWorkspaceConfiguration({ workspaceId, includeEnvironments: true })
          .catch(() => undefined);
        const published = confirmed?.catalog?.environments.find(item => item.id === change.id);
        if (confirmed && published?.snapshot?.id === expected && published.published) {
          setConfig(confirmed);
          openEditor(published.draft, published.id);
          setNotice("Verified private publication after reloading. Existing chats keep their original snapshot.");
          onChanged?.();
          return;
        }
      }
      const server = reason instanceof AppServerClientError ? reason.serverError : undefined;
      setError(server?.code === "conflict" ? server.message :
        reason instanceof AppServerClientError && reason.code === "transport" && change.action === "save" && change.draft.access
          ? "Couldn’t confirm access settings. Check your connection and Desktop version, then reload to verify before retrying."
          : "Couldn’t confirm the change. Check repository access and reload to review the saved version.");
    } finally { setSaving(false); setOperation(undefined); }
  }
  const filtered = catalog?.environments.filter(({ draft, published }) =>
    [draft.name, published?.name, ...draft.repositories.map(repoName), ...(published?.repositories.map(repoName) ?? [])].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const selected = current && catalog?.defaults?.[current.id];
  useEffect(() => {
    if (catalog) labelRef.current?.(selected
      ? catalog.environments.find(item => item.id === selected)?.published?.name ?? "Environment unavailable"
      : "Default environment", config);
    else if (error) labelRef.current?.("Environment unavailable");
  }, [catalog, selected, error, config]);
  const create = () => current && openEditor({ name: "", repositories: [], installScript: "", startInstructions: "",
    access: defaultEnvironmentAccess });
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
      if (discard()) { if (menu && !choicesOnly) setManage(true); setEditor(undefined); setConfig(undefined); setAttempt(n => n + 1); }
    }}>Reload</button></p>}
    {!catalog && !error && <p role="status" className="p-3 text-zinc-400">Loading environments…</p>}
  </>;
  const inSettings = !tab && !menu && !composer;
  const primary = modal ? "lc-dialog-primary px-4 py-2 text-sm font-medium" : inlinePrimary;
  const secondary = modal ? "lc-dialog-button px-3 py-2 text-sm disabled:opacity-40" : inlineSecondary;
  const list = <section className={inSettings ? "space-y-3 lc-settings-environments" : "space-y-4 text-sm text-zinc-100"}>
    <div className="flex flex-wrap items-center gap-2">
      <h3 className="mr-auto font-medium">Environments</h3>
      <input className={(menu ? "lc-dialog-control w-full px-3 py-2 text-sm" : field) + " max-w-44"} type="search" value={query} placeholder="Search" aria-label="Search environments" onChange={e => setQuery(e.target.value)} />
      <button type="button" className={(menu ? primary : inlinePrimary) + " flex items-center gap-1"} disabled={!current || saving} onClick={create}><Plus size={16} />Create environment</button>
    </div>
    <div className={inSettings ? "lc-preference-rows divide-y divide-white/10" : "divide-y divide-white/10"}>
      <div className="flex justify-between pb-2 pr-10 text-xs text-zinc-400"><span>Environment</span><span>Sharing</span></div>
      {filtered?.map(item => {
        const repos = item.draft.repositories;
        const summary = item.prepared ? "Ready to publish" : !item.published ? "Draft" : !item.snapshot ? "Rebuild required"
          : JSON.stringify(item.draft) !== JSON.stringify(item.published) ? "Unpublished edits"
          : selected === item.id ? "Selected" : "Ready";
        return <button type="button" key={item.id} className="flex w-full items-center gap-4 py-3 text-left hover:bg-white/5"
          aria-label={"Edit " + item.draft.name} onClick={() => openEditor(item.draft, item.id)}>
          <span className="min-w-0 flex-1">
            <span className="block truncate">{item.draft.name}</span>
            <span className="block truncate text-xs text-zinc-400">{repoName(repos[0]!)} {repos.length > 1 && "+" + (repos.length - 1) + " more"} · {summary}</span>
          </span>
          <span className="text-zinc-400">Private</span><Ellipsis size={18} aria-hidden />
        </button>;
      })}
      {filtered?.length === 0 && <p className="py-5 text-center text-zinc-400">{query ? "No matching environments" : "No saved environments yet"}</p>}
    </div>
  </section>;
  const menuItem = "ui-popover-item min-h-9 gap-2 disabled:opacity-50";
  const lifecycle = catalog && editor && <div className="flex flex-wrap items-center gap-2">
    {entry && <button type="button" className="mr-auto text-rose-300" disabled={saving} onClick={() => {
      if (window.confirm("Delete this draft and publication? Existing chats keep their snapshots.")) void save({ action: "delete", id: entry.id, revision: catalog.revision });
    }}>Delete</button>}
    <button type="button" className={secondary} disabled={saving} onClick={() => { if (discard()) { if (menu) setManage(true); setEditor(undefined); setNotice(""); setError(""); } }}>Back</button>
    {entry && !dirty && <>
      {project.openSetup && <button type="button" className={secondary} disabled={saving || composer?.disabled}
        onClick={() => void save({ action: "save", id: entry.id, draft: entry.draft, revision: catalog.revision }, true)}>Set up in new chat</button>}
      {entry.snapshot && entry.published && supports(entry.published) && <button type="button" className={secondary} disabled={saving}
        onClick={() => select(selected === entry.id ? null : entry.id)}>{selected === entry.id ? "Use default" : "Use for new chats"}</button>}
      <button type="button" className={entry.prepared ? secondary : primary} disabled={saving || !supports(entry.draft)}
        onClick={() => void save({ action: "build", id: entry.id, revision: catalog.revision })}>{entry.prepared ? "Rebuild" : "Build & verify"}</button>
      {entry.prepared && <button type="button" className={primary} disabled={saving || !supports(entry.draft)}
        onClick={() => void save({ action: "publish", id: entry.id, revision: catalog.revision })}>Publish</button>}
    </>}
  </div>;
  const contents = <>
      {!sidebar && !(tab && editor) && status}
      {catalog && current && (editor ? <>
        <div className={sidebar || tab ? "min-h-0 flex-1 overflow-auto p-5" : undefined}>
        <fieldset disabled={saving} className="min-w-0 space-y-4">
          {!picking && suggestion && <button type="button" className={secondary} onClick={() => {
            setEditor({ ...editor, draft: { ...editor.draft, ...suggestion } });
            setNotice("Review the proposed script and instructions before saving.");
          }}>Load suggestion from chat</button>}
          {picking && !entry && !project.openSetup && <p role="alert">Open a connected Cloud project to start setup.</p>}
          <CloudEnvironmentEditor embedded={Boolean(tab)} draft={editor.draft} current={current} picking={picking} listRepositories={client.listRepositories}
            writes={editor.writes} change={(draft, writes = editor.writes) => { setEditor({ ...editor, draft, writes }); setNotice(""); }} />
          {!picking && snapshot && <div className={tab ? "rounded-xl bg-white/5 p-3 text-xs text-zinc-300" : "lc-dialog-inset lc-dialog-muted p-3 text-xs"}>
            {entry?.prepared ? "Verified draft" : "Published snapshot"} · {snapshot.size.toLocaleString()} bytes · SHA-256 {snapshot.sha256.slice(0, 12)}
            {snapshot.repositories.map(repo => <p key={repo.id}>{repoName(repo)} · {repo.commit.slice(0, 9)}</p>)}
          </div>}
          {!picking && !supports(editor.draft) && <p>Open {repoName(editor.draft.repositories[0]!)} to build this environment.</p>}
          {tab && !picking && lifecycle}
        </fieldset>
        </div>
        <div className={sidebar || tab
          ? "max-h-[40%] shrink-0 overflow-y-auto border-t p-3 " + (tab ? "border-white/10" : "border-[var(--lc-color-border-subtle)]")
          : "mt-5"}>
        {(sidebar || tab) && status}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {saving && <SetupProgress key={operation} operation={operation} />}
          {picking ? <>
            <span className={tab ? "mr-auto text-zinc-400" : "mr-auto lc-dialog-muted"}>{editor.draft.repositories.length || "None"} selected</span>
            <button type="button" className={secondary} disabled={saving} onClick={dismiss}>Cancel</button>
            <button type="button" className={secondary} disabled={saving || !editor.draft.repositories.length} onClick={() => {
              const name = nextEnvironmentName(editor.draft.repositories[0]!.name, catalog);
              setEditor({ ...editor, draft: { ...editor.draft, name } });
              setPicking(false);
            }}>Configure manually</button>
            <button type="button" className={primary} disabled={saving || !editor.draft.repositories.length || (!entry && !project.openSetup)} onClick={() => {
              const name = nextEnvironmentName(editor.draft.repositories[0]!.name, catalog);
              void save({ action: "save", draft: { ...editor.draft, name }, revision: catalog.revision }, true);
            }}>Get started</button>
          </> : <>
            {tab && <span className="mr-auto max-w-full truncate text-xs text-zinc-400">Started from {tab.initial?.name ?? editor.initial.name}</span>}
            {!tab && lifecycle}
            {(tab || !entry || dirty) && <button type="button" className={primary} disabled={!canSave || Boolean(entry && !dirty)}
              onClick={() => void save({ action: "save", draft: editor.draft, id: editor.id, secretWrites: editor.writes, revision: catalog.revision })}>{tab ? "Update environment" : "Save draft"}</button>}
            {tab && entry && <button type="button" className={primary}
              disabled={Boolean(!pin || saving || dirty || !entry.snapshot || !entry.published || !supports(entry.published) || pin.snapshotId === entry.snapshot.id ||
                JSON.stringify(entry.published) !== JSON.stringify(entry.draft))}
              onClick={() => {
                if (pin && window.confirm("Use this verified publication on the next checkout? A running task keeps its current environment."))
                  void save({ action: "apply", id: entry.id, revision: catalog.revision, ...pin });
              }}>Apply to this chat</button>}
          </>}
        </div>
        </div>
      </> : list)}
  </>;
  if (tab) return <div className="flex h-full min-h-0 flex-col text-[length:var(--lc-text-body)] text-zinc-100">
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
            onClick={() => usable ? select(item.id) : openEditor(item.draft, item.id)}>
            <Cloud size={16} className="shrink-0" /><span className="truncate">{def.name}</span>
            {!choicesOnly && <span className="truncate text-zinc-400">{def.repositories[0]?.name} {def.repositories.length > 1 && "+" + (def.repositories.length - 1)}{!item.snapshot && " · Draft"}</span>}
            {selected === item.id && <Check size={15} className="ml-auto" />}
          </button>;
        })}
        {!choicesOnly && <>
        <div role="separator" className="my-1 border-t border-white/10" />
        <button type="button" role="menuitem" disabled={saving} className={menuItem} onClick={create}><Plus size={16} />Create environment</button>
        <button type="button" role="menuitem" disabled={saving} className={menuItem} onClick={() => setManage(true)}><Settings size={16} />Manage environments</button>
        </>}
      </>}
    </div> : composer && setup ? <CloudSetupActions key={setup.id} entry={setup} messages={composer.messages}
      disabled={composer.disabled} edit={draft => {
        if (environmentTab && environmentTab.project.workspaceId === workspaceId && catalog) {
          const fields = draft !== setup.draft && setupSuggestion(composer.messages, setup.draft);
          environmentTab.open({ setupId: setup.id, useProjectDefault: false,
            ...(fields && { proposal: { revision: catalog.revision, fields } }) });
          return;
        }
        setPicking(false); setNotice(""); setError("");
        setEditor({ id: setup.id, initial: setup.draft, draft });
      }} /> : composer ? null
      : <div>{!modal && status}{list}</div>}
    {modal && createPortal(<dialog ref={dialog} onCancel={e => { e.preventDefault(); dismiss(); }} onKeyDown={e => e.stopPropagation()}
      aria-label="Cloud environments" className={sidebar
        ? "lc-dialog-surface fixed inset-y-0 left-auto right-0 m-0 flex h-full max-h-full max-w-full flex-col rounded-none! border-y-0! border-r-0! text-sm"
        : "lc-dialog-surface fixed inset-0 m-auto max-h-[90dvh] w-[min(36rem,94vw)] overflow-auto p-6 text-sm"}
      style={sidebar ? { width: expanded ? "100%" : "min(38rem,100%)" } : undefined}>
      <div className={sidebar ? "flex items-center gap-2 border-b border-[var(--lc-color-border-subtle)] px-5 py-3" : "mb-3 flex items-center justify-between"}>
        <h2 className="mr-auto text-lg font-medium">{sidebar ? "Cloud environment" : picking && editor ? "" : "Cloud environments"}</h2>
        {sidebar && <button type="button" className="lc-dialog-icon p-1.5" aria-label={expanded ? "Collapse environment" : "Expand environment"}
          onClick={() => setExpanded(!expanded)}>{expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}</button>}
        <button type="button" className="lc-dialog-icon p-1.5" disabled={saving} aria-label="Close environments" onClick={dismiss}><X size={18} /></button>
      </div>
      {contents}
    </dialog>, document.body)}
  </>;
}
