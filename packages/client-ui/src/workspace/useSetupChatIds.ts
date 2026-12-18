import { useEffect, useMemo, useState } from "react";
import type { AppServerClient } from "@legioncode/sdk";
import { resolveSetupChat } from "./cloudEnvironmentSetup.js";

type Chat = { id: string; workspaceId?: string | null; name?: string; title?: string };
type Reader = Pick<AppServerClient, "inspectCheckout" | "readHostedWorkspaceConfiguration">;
const none: ReadonlySet<string> = new Set();

// Session lists refresh while tasks run. Probe each setup candidate once per
// authenticated client and keep classification separate from workspace access.
export function useSetupChatIds(client: Reader | null, sessions: readonly Chat[]) {
  const cache = useMemo(() => ({ client, checks: new Map<string, Promise<boolean>>() }), [client]);
  const [result, setResult] = useState<{ client: Reader; ids: ReadonlySet<string> }>();
  useEffect(() => {
    const { client, checks } = cache;
    if (!client) return;
    let current = true;
    const pending = sessions.filter(item => item.workspaceId &&
      (item.title ?? item.name)?.startsWith("Set up "));
    async function check() {
      for (const item of pending) {
        if (!current || !client || !item.workspaceId) return;
        const workspaceId = item.workspaceId;
        const key = JSON.stringify([item.id, item.workspaceId, item.title ?? item.name]);
        let answer = checks.get(key);
        if (!answer) {
          answer = client.inspectCheckout({ sessionId: item.id, operation: { kind: "describe" } })
            .then(async pin => {
              if (pin.kind !== "describe") return false;
              if (pin.setupEnvironmentId) return true;
              const setup = await resolveSetupChat(client, workspaceId, pin, item.title ?? item.name ?? "");
              return setup?.matches ?? false;
            }).catch(() => {
              checks.delete(key);
              console.warn("Could not check setup chat placement. Retrying on the next session refresh.");
              return false;
            });
          checks.set(key, answer);
        }
        if (await answer && current) {
          setResult(previous => previous?.client === client && previous.ids.has(item.id) ? previous : ({
            client, ids: new Set([...(previous?.client === client ? previous.ids : []), item.id]),
          }));
        }
      }
    }
    void check();
    return () => { current = false; };
  }, [cache, sessions]);
  return result?.client === client ? result.ids : none;
}
