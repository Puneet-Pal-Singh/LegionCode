import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CheckCircle2, ChevronDown, Cloud, CloudCog, Plus, X } from "lucide-react";
import { AppServerClientError, type AppServerClient, type HostedWorkspaceConfiguration } from "@legioncode/sdk";
import type { CloudEnvironmentCatalog, CloudEnvironmentChange, CloudEnvironmentDefinition } from "@repo/platform-protocol";
import { composerWorkspaceChipClass } from "../conversation/ComposerWorkspaceBar.js";
import { setupRequest, setupSuggestion, type SetupMessage } from "./cloudEnvironmentSetup.js";
import { CloudEnvironmentEditor, field, primary, repoName, secondary } from "./CloudEnvironmentEditor.js";

export type EnvironmentProject = {
  client: Pick<AppServerClient, "readHostedWorkspaceConfiguration" | "updateHostedWorkspaceConfiguration"> &
    Partial<Pick<AppServerClient, "listRepositories">>;
  workspaceId: string;
  scopeKey: string;
};
type Entry = CloudEnvironmentCatalog["environments"][number];
type Composer = { messages?: readonly SetupMessage[]; input: string; onChange: (input: string) => void; disabled?: boolean };
type Props = { project: EnvironmentProject; composer?: Composer };
type Applied = { definition: CloudEnvironmentDefinition; prefix: string };
type Editor = { id?: string; initial: CloudEnvironmentDefinition; draft: CloudEnvironmentDefinition };

function instructions(definition: CloudEnvironmentDefinition, current: string, setup: boolean) {
  return [
    (setup ? "Set up" : "Use") + " the Cloud environment “" + definition.name + "” for " + current + ".",
    "Only the current project is checked out. This environment covers " + definition.repositories.map(repoName).join(", ") + ".",
    setup ? setupRequest(definition.name)
      : "Check the current environment first. Use the following setup as needed before working on my task. Report any setup failures.",
    definition.installScript.trim() && "Install script\n" + definition.installScript,
    definition.startInstructions.trim() && "Startup instructions\n" + definition.startInstructions,
  ].filter(Boolean).join("\n\n") + "\n\n";
}

export function CloudEnvironments(props: Props) {
  return <EnvironmentLauncher key={JSON.stringify([props.project.scopeKey, props.project.workspaceId])} {...props} />;
}

function EnvironmentLauncher({ project, composer }: Props) {
  const [open, setOpen] = useState(false);
  const [applied, setApplied] = useState<Applied>();
  const selected = composer && applied && composer.input.startsWith(applied.prefix) ? applied : undefined;
  return <>
    <button type="button" className={composer ? composerWorkspaceChipClass : "lc-key-action"}
      disabled={composer?.disabled} aria-haspopup="dialog" onClick={() => setOpen(true)}>
      {composer ? <><Cloud size={15} aria-hidden /><span className="max-w-44 truncate">{selected?.definition.name ?? "Default environment"}</span>
        <ChevronDown size={13} aria-hidden /></> : "Manage environments"}
    </button>
    {open && createPortal(<CatalogDialog project={project} close={() => setOpen(false)}
      messages={composer?.messages} selected={selected?.definition} disabled={composer?.disabled}
      apply={composer ? (definition, prefix = "") => {
        if (composer.disabled) return;
        composer.onChange(prefix + composer.input.slice(selected?.prefix.length ?? 0));
        setApplied(definition ? { definition, prefix } : undefined);
        setOpen(false);
      } : undefined} />, document.body)}
  </>;
}

function CatalogDialog({ project, close, apply, selected, disabled, messages }: {
  messages?: readonly SetupMessage[];
  project: EnvironmentProject; close: () => void; selected?: CloudEnvironmentDefinition; disabled?: boolean;
  apply?: (definition?: CloudEnvironmentDefinition, prefix?: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [config, setConfig] = useState<HostedWorkspaceConfiguration>();
  const [editor, setEditor] = useState<Editor>();
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const { client, workspaceId } = project;
  // A save can outlive the dialog or a change of active conversation.
  const activeComposer = useRef<typeof apply>(undefined);
  useLayoutEffect(() => {
    activeComposer.current = disabled ? undefined : apply;
    return () => { activeComposer.current = undefined; };
  }, [apply, disabled]);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  useEffect(() => {
    let active = true;
    setError("");
    void client.readHostedWorkspaceConfiguration({ workspaceId, includeEnvironments: true }).then(result => {
      if (!active) return;
      if (!result.catalog || !result.repository.providerRepoId) setError("Cloud environments are unavailable for this project.");
      else setConfig(result);
    }, () => { if (active) setError("Couldn’t load environments. Check your Cloud connection."); });
    return () => { active = false; };
  }, [client, workspaceId, attempt]);
  const catalog = config?.catalog;
  const current = config?.repository.providerRepoId ? {
    id: config.repository.providerRepoId, name: config.repository.name, owner: config.repository.owner,
  } : undefined;
  const entry = catalog?.environments.find(item => item.id === editor?.id);
  const dirty = editor && JSON.stringify(editor.initial) !== JSON.stringify(editor.draft);
  const suggestion = entry && !dirty && entry.draft.repositories.some(repo => repo.id === current?.id) ? setupSuggestion(messages, entry.draft) : undefined;
  const discard = () => !saving && (!dirty || window.confirm("Discard unsaved environment changes?"));
  const dismiss = () => { if (discard()) close(); };
  const openEditor = (draft: CloudEnvironmentDefinition, id?: string) => {
    setError(""); setNotice(""); setEditor({ initial: draft, draft, id });
  };
  const supports = (definition: CloudEnvironmentDefinition) => definition.repositories.some(repo => repo.id === current?.id);
  const canSave = Boolean(editor?.draft.name.trim() && editor.draft.repositories.length && !saving);
  async function save(change: CloudEnvironmentChange, startSetup = false) {
    if (!config || saving) return;
    setSaving(true); setError(""); setNotice("");
    try {
      const result = await client.updateHostedWorkspaceConfiguration({
        workspaceId, expectedVersion: config.version, patch: { environmentChange: change },
      });
      if (!result.catalog) throw new Error("Missing catalog");
      setConfig(result);
      if (change.action === "save") {
        const updated = change.id ? result.catalog.environments.find(item => item.id === change.id)
          : result.catalog.environments.find(item => !catalog?.environments.some(previous => previous.id === item.id));
        if (!updated) throw new Error("Missing draft");
        if (startSetup && current && activeComposer.current && supports(updated.draft)) {
          activeComposer.current(updated.draft, instructions(updated.draft, repoName(current), true));
          return;
        }
        openEditor(updated.draft, updated.id);
        setNotice("Draft saved. Review it before publishing.");
      } else {
        setEditor(undefined); setQuery("");
        setNotice(change.action === "publish" ? "Setup published for future chats. Fresh sandboxes may need to reinstall dependencies." : "Environment deleted.");
      }
    } catch (reason) {
      const server = reason instanceof AppServerClientError ? reason.serverError : undefined;
      setError(server?.code === "conflict" ? server.message : "Couldn’t confirm the change. Check repository access and reload to review the saved version.");
    } finally { setSaving(false); }
  }
  const filtered = catalog?.environments.filter(({ draft, published }) =>
    [draft.name, published?.name, ...draft.repositories.map(repoName), ...(published?.repositories.map(repoName) ?? [])].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const showList = () => { setError(""); setNotice(""); setEditor(undefined); };
  return <dialog ref={dialog} aria-label="Cloud environments" onCancel={e => { e.preventDefault(); dismiss(); }}
    onKeyDown={event => event.stopPropagation()}
    className="fixed inset-0 m-auto max-h-[90dvh] w-[min(36rem,94vw)] overflow-auto rounded-3xl border border-white/10 bg-[#222] p-0 text-sm text-zinc-100 shadow-2xl backdrop:bg-black/60">
    <div className="sticky top-0 z-10 flex items-center gap-3 bg-[#222] px-6 py-5">
      <CloudCog size={24} className="text-sky-400" aria-hidden />
      <h2 className="grow text-xl font-semibold tracking-tight">{editor ? entry ? "Edit environment" : "Create a cloud environment" : "Cloud environments"}</h2>
      <button type="button" className="rounded-full p-1.5 hover:bg-white/10" disabled={saving} aria-label="Close environments" onClick={dismiss}><X size={18} /></button>
    </div>
    {notice && <p role="status" className="mx-6 mb-4 flex items-center gap-2 rounded-xl bg-emerald-400/10 p-3 text-emerald-200"><CheckCircle2 size={16} />{notice}</p>}
    {error && <div role="alert" className="mx-6 mb-4 text-rose-300">{error} <button className="underline" type="button" onClick={() => {
      if (discard()) { showList(); setConfig(undefined); setAttempt(value => value + 1); }
    }}>Reload</button></div>}
    {!catalog && !error && <p role="status" className="p-6">Loading environments…</p>}
    {catalog && current && (editor ? <>
      <fieldset className="min-w-0 px-6" disabled={saving}>
        {suggestion && (suggestion.installScript !== editor.draft.installScript || suggestion.startInstructions !== editor.draft.startInstructions) &&
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-sky-400/10 p-3">
            <p>Review the setup proposed in the latest reply.</p>
            <button type="button" className={secondary} onClick={() => {
              setNotice("Review the proposed script and instructions before saving.");
              setEditor({ ...editor, draft: { ...editor.draft, ...suggestion } });
            }}>Load suggestion</button>
          </div>}
        {apply && <p className="mb-4 text-zinc-400">{!supports(editor.draft)
          ? "Select the current project to use this setup here."
          : entry ? "Apply edits to your next message without changing the published setup." :
            "Get started saves a draft and prepares a setup request for review. Apply to this chat uses your edits once without saving."}</p>}
        <CloudEnvironmentEditor draft={editor.draft} current={current} listRepositories={client.listRepositories}
          change={draft => { setEditor({ ...editor, draft }); setNotice(""); }} />
      </fieldset>
      <div className="sticky bottom-0 mt-5 flex flex-wrap items-center justify-end gap-2 border-t border-white/10 bg-[#222] p-4">
        {entry && <button type="button" className="mr-auto px-2 text-rose-300" disabled={saving} onClick={() => {
          if (window.confirm("Delete this draft and its published environment?")) void save({ action: "delete", id: entry.id, revision: catalog.revision });
        }}>Delete</button>}
        <button type="button" className={secondary} disabled={saving} onClick={() => { if (discard()) showList(); }}>Back</button>
        {apply && <button type="button" className={secondary} disabled={disabled || !canSave || !supports(editor.draft)}
          onClick={() => apply(editor.draft, instructions(editor.draft, repoName(current), false))}>Apply to this chat</button>}
        {entry && !dirty ? <>
          {apply && <button type="button" className={secondary} disabled={disabled || saving || !supports(entry.draft)}
            onClick={() => apply(entry.draft, instructions(entry.draft, repoName(current), true))}>Set up in chat</button>}
          <button type="button" className={primary} disabled={saving || JSON.stringify(entry.draft) === JSON.stringify(entry.published)}
            onClick={() => void save({ action: "publish", id: entry.id, revision: catalog.revision })}>{entry.published ? "Republish" : "Publish"}</button>
        </> : <>
          <button type="button" className={apply && !entry ? secondary : primary} disabled={!canSave}
            onClick={() => void save({ action: "save", draft: editor.draft, id: editor.id, revision: catalog.revision })}>Save draft</button>
          {apply && !entry && <button type="button" className={primary} disabled={disabled || !canSave || !supports(editor.draft)}
            onClick={() => void save({ action: "save", draft: editor.draft, revision: catalog.revision }, true)}>Get started</button>}
        </>}
      </div>
    </> : <div className="space-y-4 px-6 pb-6">
      <p className="text-zinc-400">Private to your account. {apply ? "Choose a setup for your next message. Publishing saves instructions only. Installed files stay in the original sandbox." : "Save a draft here, then open it from the Cloud composer to set it up in chat."}</p>
      <div className="flex flex-wrap items-center gap-2">
        <input className={field + " min-w-32 flex-1"} type="search" value={query} placeholder="Search environments" aria-label="Search environments" onChange={e => setQuery(e.target.value)} />
        <button type="button" className={primary + " flex items-center gap-1"} onClick={() =>
          openEditor({ name: current.name, repositories: [current], installScript: "", startInstructions: "" })}><Plus size={16} />Create environment</button>
      </div>
      {selected && <div className="flex flex-wrap items-center gap-2 border-b border-white/10 pb-4">
        <span className="w-full truncate text-zinc-300">In this message · {selected.name}</span>
        <button type="button" disabled={disabled} className={secondary} onClick={() => apply?.()}>Use default environment</button>
        <button type="button" disabled={disabled} className={secondary}
          onClick={() => openEditor({ ...selected, name: catalog.environments.some(item =>
            [item.draft.name, item.published?.name].includes(selected.name)) ? "" : selected.name })}>Save for future chats</button>
      </div>}
      <div className="divide-y divide-white/10">
        {!filtered?.length && <p className="py-4 text-center text-zinc-400">{query ? "No matching environments" : "No saved environments yet"}</p>}
        {filtered?.map(item => <EnvironmentRow key={item.id} item={item} edit={() => openEditor(item.draft, item.id)}
          disabled={disabled || !item.published || !supports(item.published)}
          apply={apply && item.published ? () => {
            if (item.published) apply(item.published, instructions(item.published, repoName(current), false));
          } : undefined} />)}
      </div>
    </div>)}
  </dialog>;
}

function EnvironmentRow({ item, edit, apply, disabled }: { item: Entry; edit: () => void; apply?: () => void; disabled: boolean }) {
  const published = item.published;
  return <div className="flex flex-wrap items-center gap-2 py-3">
    <div className="min-w-0 flex-1 basis-40">
      <strong className="block truncate">{published?.name ?? item.draft.name}</strong>
      <p className="break-words text-xs text-zinc-400">{!published ? "Draft" : JSON.stringify(published) === JSON.stringify(item.draft) ? "Published" : "Unpublished edits"} · {(published ?? item.draft).repositories.map(repoName).join(", ")}</p>
    </div>
    <button type="button" className={secondary} onClick={edit}>Edit</button>
    {apply && <button type="button" className={primary} disabled={disabled} onClick={apply}>Apply to this chat</button>}
  </div>;
}
