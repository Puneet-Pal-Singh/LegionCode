import { FileText, Globe } from "lucide-react";
import { createContext, useCallback, useContext, useId, useLayoutEffect, useState, type ReactNode } from "react";
import { SectionHeading, summaryActionClass, summaryRowClass } from "./SummaryRows.js";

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

export function SummaryArtifacts({ close }: { close: () => void }) {
  const items = useContext(Artifacts);
  if (!items.length) return null;
  return <section aria-label="Artifacts">
    <SectionHeading>Artifacts</SectionHeading>
    <div className="max-h-60 overflow-y-auto overscroll-contain">
      {items.map(item => {
        const html = /\.html?$/iu.test(item.name);
        const Icon = html ? Globe : FileText;
        const content = <>
          <Icon size={15} aria-hidden className={/\.pdf$/iu.test(item.name) ? "shrink-0 text-red-400" : "shrink-0 text-sky-400"} />
          <span className="min-w-0 flex-1 truncate" dir="auto">{item.label}</span>
        </>;
        const style = summaryRowClass + " " + summaryActionClass;
        return "href" in item
          ? <a key={item.id} className={style} href={item.href} title={item.href} target="_blank"
              rel="noreferrer noopener" data-conversation-link="" onClick={close}>{content}</a>
          : <button key={item.id} type="button" className={style} title={item.name}
              onClick={() => { close(); item.open(); }}>{content}</button>;
      })}
    </div>
  </section>;
}
