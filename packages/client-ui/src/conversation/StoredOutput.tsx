import { FolderOpen } from "lucide-react";
import { createContext, useContext, useEffect, useState } from "react";

type Output = {
  kind: "artifact" | "attachment" | "visualization" | "export" | "snapshot";
  name: string;
  content: string;
};
type Storage = {
  automatic: boolean;
  save: (output: Output & { message: string; reveal: boolean }) => Promise<string>;
};
export const OutputStorage = createContext<Storage | undefined>(undefined);
export const OutputMessage = createContext<string | undefined>(undefined);

export function useStoredOutput({ kind, name, content }: Output, automatic = true) {
  const storage = useContext(OutputStorage);
  const message = useContext(OutputMessage);
  const [state, setState] = useState<{ content: string; path?: string; failed?: boolean }>();
  const enabled = !!(message && storage && content);
  useEffect(() => {
    if (!message || !content || !storage?.automatic || !automatic) return;
    let current = true;
    void storage.save({ message, kind, name, content, reveal: false }).then(
      path => { if (current) setState({ content, path }); },
      () => { if (current) setState({ content, failed: true }); },
    );
    return () => { current = false; };
  }, [kind, name, message, content, storage, automatic]);
  async function reveal() {
    if (!storage || !message) return;
    try {
      const path = await storage.save({ message, kind, name, content, reveal: true });
      setState({ content, path });
    } catch { setState({ content, failed: true }); }
  }
  const saved = state?.content === content ? state : undefined;
  const label = saved?.path ? "Show in folder" : "Save and show in folder";
  return {
    path: saved?.path,
    button: enabled && <>
      <button type="button" aria-label={label + " · " + name} title={saved?.path ?? label}
        className="rounded p-1 text-zinc-500 hover:text-zinc-300" onClick={() => void reveal()}>
        <FolderOpen size={15} aria-hidden="true" />
      </button>
      {saved?.failed && <span role="status" className="text-xs text-red-400">Couldn’t save {name}. Check Storage.</span>}
    </>,
  };
}

export function StoredOutput({ automatic, ...output }: Output & { automatic?: boolean }) {
  return useStoredOutput(output, automatic).button;
}
