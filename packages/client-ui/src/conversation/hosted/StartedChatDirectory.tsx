import { createContext, useCallback, useContext, useLayoutEffect, useState, type ReactNode } from "react";
import type { HostedSession } from "@repo/platform-protocol";
import type { SpawnedChat } from "./ChatPopup.js";
import { workerTitle, type CloudHost } from "./cloudDispatch.js";

type Entry = Pick<SpawnedChat, "id" | "title" | "phase" | "open"> & { location: "Local" | "Cloud" };
type Register = (entries: Entry[]) => () => void;
const RegisterChats = createContext<Register | null>(null);
const Directory = createContext<readonly Entry[]>([]);
export const useStartedChats = () => useContext(Directory);

// The composer owns the live subscriptions. Share its scoped rows with the
// summary without opening another stream or retaining a previous workspace.
export function StartedChatDirectory({ scope, children }: { scope: string; children: ReactNode }) {
  const [current, setCurrent] = useState<{ scope: string; entries: Entry[] }>();
  const register = useCallback<Register>(entries => {
    setCurrent({ scope, entries });
    return () => setCurrent(last => last?.entries === entries ? undefined : last);
  }, [scope]);
  return <RegisterChats.Provider value={register}>
    <Directory.Provider value={current?.scope === scope ? current.entries : []}>{children}</Directory.Provider>
  </RegisterChats.Provider>;
}

export function useRegisterChats(local: readonly SpawnedChat[], host: CloudHost | undefined,
  sessions: readonly HostedSession[], phases: Record<string, string>) {
  const register = useContext(RegisterChats);
  useLayoutEffect(() => {
    if (!register) return;
    const rows: Entry[] = local.map(({ id, title, phase, open }) => ({ id, title, phase, open, location: "Local" }));
    if (host) for (const session of sessions) {
      rows.push({ id: session.id, location: "Cloud", title: workerTitle(session),
        phase: phases[session.id] ?? "Preparing", open: () => host.open(session.id) });
    }
    return register(rows);
  }, [register, local, host, sessions, phases]);
}
