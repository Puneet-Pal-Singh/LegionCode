import { ChevronDown, FileText, Globe, X } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { useSummaryArtifact } from "../../workspace/SummaryArtifacts.js";
import { useOutsideDismiss } from "../../hooks/useOutsideDismiss.js";
import { HtmlPreview } from "../../files/HtmlPreview.js";
import { useStoredOutput } from "../StoredOutput.js";
import type { ArtifactOpenHandler } from "../artifactOpen.js";
import { replyActionsClass, replyCardClass, replyOpenClass, replyRowClass } from "./replyCardStyles.js";

export type ReplyDocument = {
  name: string;
  title?: string;
} & ({ source: string; href?: never } | { href: string; source?: never });

export function download(name: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: "text/plain;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function DocumentCards({ documents, open }: { documents: ReplyDocument[]; open?: ArtifactOpenHandler }) {
  return <section aria-label="Documents" className={replyCardClass + " divide-y divide-[var(--lc-color-border-subtle)]"}>
    {documents.map((doc, index) => <DocumentRow key={index + doc.name} doc={doc} open={open} />)}
  </section>;
}

function DocumentRow({ doc, open }: { doc: ReplyDocument; open?: ArtifactOpenHandler }) {
  const { name, href, source } = doc;
  const html = /\.html?$/iu.test(name);
  const pdf = /\.pdf$/iu.test(name);
  const [expanded, setExpanded] = useState(false);
  const [copy, setCopy] = useState("");
  const actions = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const saved = useStoredOutput({ kind: "artifact", name, content: source ?? "" });
  useOutsideDismiss(actions, expanded, () => setExpanded(false), { escapeFocusRef: trigger });
  const button = "px-2.5 py-1 hover:bg-current/5";
  const openButton = replyOpenClass + " rounded-l-lg hover:bg-current/5";
  const label = doc.title || name;
  const view = useCallback(() => {
    setExpanded(false);
    if (source === undefined) return;
    if (open) open(name, source);
    else dialog.current?.showModal();
  }, [name, open, source]);
  useSummaryArtifact(name, label, href, view);
  return <div className={replyRowClass}>
    {html ? <Globe size="1.1em" aria-hidden className="shrink-0 text-sky-400" /> :
      <FileText size="1.1em" aria-hidden className={pdf ? "shrink-0 text-red-400" : "shrink-0 text-blue-400"} />}
    <span className="min-w-0 flex-1 truncate" title={label}>{label}</span>
    <div ref={actions} className={replyActionsClass + " relative"}>
      {href ? <a className={openButton} data-conversation-link="" title={href} aria-label={"Open " + name}
        target="_blank" rel="noreferrer noopener" href={href}>Open</a> :
        <button type="button" className={openButton} aria-label={"Open " + name} onClick={view}>Open</button>}
      <button type="button" className="grid size-8 place-items-center rounded-r-lg hover:bg-current/5" ref={trigger}
        aria-expanded={expanded} aria-label={"More actions for " + name} onClick={() => { setCopy(""); setExpanded(!expanded); }}>
        <ChevronDown size="1em" aria-hidden />
      </button>
      {expanded && <div className="absolute bottom-full right-0 z-10 mb-1 grid w-max max-w-52 gap-1 rounded-xl border border-[var(--lc-color-border-subtle)] bg-[var(--lc-color-surface-elevated)] p-1 shadow-lg">
        <button type="button" className={button} onClick={async () => {
          try { await navigator.clipboard.writeText(href ?? source ?? ""); setCopy("Copied"); }
          catch { setCopy("Couldn’t copy"); }
        }}>{copy || (href ? "Copy link" : "Copy source")}</button>
        {source !== undefined && <>
          <button type="button" className={button} onClick={() => {
            download(html ? name + ".txt" : name, source);
            setExpanded(false);
          }}>{html ? "Download source" : "Download"}</button>
          {saved.button}
        </>}
      </div>}
    </div>
    {source !== undefined && !open && <dialog ref={dialog} aria-label={label}
      className="m-auto w-[min(90vw,60rem)] rounded-2xl bg-[var(--lc-color-surface-elevated)] p-4 text-inherit backdrop:bg-black/50">
      <div className="mb-3 flex items-center justify-between gap-3">
        <span className="truncate">{label}</span>
        <button type="button" onClick={() => dialog.current?.close()} aria-label="Close document"><X size={18} /></button>
      </div>
      {html ? <HtmlPreview content={source} title={label} /> : <pre className="whitespace-pre-wrap">{source}</pre>}
    </dialog>}
  </div>;
}
