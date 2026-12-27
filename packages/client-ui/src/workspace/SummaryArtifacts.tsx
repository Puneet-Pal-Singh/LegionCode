import { FileSpreadsheet, FileText, Globe } from "lucide-react";
import { createContext, useCallback, useContext, useId, useLayoutEffect, useState, type ReactNode } from "react";
import { summaryActionClass, summaryRowClass } from "./SummaryRows.js";

type Artifact = { id: string; name: string; label: string } & ({ href: string } | { open: () => void });
type Register = (item: Artifact) => () => void;
const RegisterArtifact = createContext<Register | null>(null);
const Artifacts = createContext<readonly Artifact[]>([]);

// Share the mounted cards' validated targets. Don't parse the transcript again
// or fetch a second copy of a saved artifact when opening the summary.
export function ArtifactDirectory({ scope, children }: { scope: string; children: ReactNode }) {
  const [entries, setEntries] = useState(new Map<Artifact, string>());
  const register = useCallback<Register>(item => {
    setEntries(previous => new Map(previous).set(item, scope));
    return () => setEntries(previous => {
      const next = new Map(previous);
      next.delete(item);
      return next;
    });
  }, [scope]);
  const items = Array.from(entries.keys()).filter(item => entries.get(item) === scope);
  return <RegisterArtifact.Provider value={register}>
    <Artifacts.Provider value={items}>{children}</Artifacts.Provider>
  </RegisterArtifact.Provider>;
}

export function useSummaryArtifact(name: string, label: string, href?: string, open?: () => void) {
  const register = useContext(RegisterArtifact);
  const id = useId();
  useLayoutEffect(() => {
    if (href) return register?.({ id, name, label, href });
    if (open) return register?.({ id, name, label, open });
  }, [register, id, name, label, href, open]);
}

export const useSummaryArtifacts = () => useContext(Artifacts);

export function OutputIcon({ name }: { name: string }) {
  if (/\.pdf$/iu.test(name)) {
    return <svg width="17" height="17" viewBox="0 0 18 18" className="shrink-0" aria-hidden="true">
      <path fill="#fa5757" d="M5 1h5l5 5v8a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3V4a3 3 0 0 1 3-3Z" />
      <path fill="#ffb3b3" d="M10 1v3a2 2 0 0 0 2 2h3Z" />
      <text x="8.5" y="14" fill="white" textAnchor="middle" fontSize="5" fontWeight="bold">PDF</text>
    </svg>;
  }
  if (/\.(xlsx?|csv|ods)$/iu.test(name)) return <FileSpreadsheet size={17} aria-hidden className="shrink-0 text-emerald-400" />;
  const Icon = /\.html?$/iu.test(name) ? Globe : FileText;
  return <Icon size={17} aria-hidden className="shrink-0 text-sky-400" />;
}

export function ArtifactRow({ item, close }: { item: Artifact; close: () => void }) {
  const content = <>
    <OutputIcon name={item.name} />
    <span className="lc-summary-title" dir="auto">{item.label}</span>
  </>;
  const style = summaryRowClass + " " + summaryActionClass;
  return "href" in item
    ? <a className={style} href={item.href} title={item.href} target="_blank"
        rel="noreferrer noopener" data-conversation-link="" onClick={close}>{content}</a>
    : <button type="button" className={style} title={item.name}
        onClick={() => { close(); item.open(); }}>{content}</button>;
}
