import { containsTeamCredential, type HarnessTeamScope } from "@repo/platform-protocol";
import type { Env } from "../../../types/ai";
import { synthesizeWithLead } from "./TeamLeadSynthesis";
import { active, teamReceipt, type Entry, type TeamStore } from "./TeamStore";

// The owner is a server-generated execution ID. It changes for every
// explicit retry. A lost dispatch acknowledgement must never buy a second call.
export async function advanceLeadReturn(
  env: Env, address: { userId: string; scope: HarnessTeamScope },
  store: TeamStore, owner: string, entry: Entry, authorized: () => Promise<boolean>,
): Promise<number> {
  const selected = (item: Entry) => item.delivery?.owner === owner &&
    item.delivery.state === "pending" && !item.job && !item.attempts.length;
  const prior = entry.leadReturn;
  if (prior?.state === "dispatched") {
    if (prior.until > Date.now()) return prior.until - Date.now();
    await store.update(items => {
      const current = items.find(selected);
      if (current?.leadReturn?.state === "dispatched") current.leadReturn = { state: "unknown" };
    });
    return 0;
  }
  if (prior?.state !== "waiting" || !selected(entry)) return 0;

  const until = Date.now() + 120_000;
  let reserved = false;
  const entries = await store.update(items => {
    reserved = false;
    const current = items.find(selected);
    if (current?.leadReturn?.state !== "waiting" || current.run.children.some(active)) return;
    if (!current.delivery || current.delivery.deadline <= until ||
        !current.run.children.some(child => child.state === "completed" && child.output?.trim())) {
      current.leadReturn = { state: "unknown" };
      return;
    }
    current.leadReturn = { state: "dispatched", until };
    reserved = true;
  });
  const claimed = entries.find(selected);
  if (!reserved || !claimed) return 0;
  let result: NonNullable<Entry["leadReturn"]> = { state: "unknown" };
  try {
    if (await authorized() && Date.now() < until) {
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(until - Date.now())]);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const observe = async () => {
        try {
          if (!(await store.update()).some(selected)) controller.abort();
          if (!signal.aborted) timer = setTimeout(() => void observe(), 5000);
        } catch {
          controller.abort();
        }
      };
      timer = setTimeout(() => void observe(), 5000);
      try {
        const { output, usage } = await synthesizeWithLead(env, address.userId, address.scope, teamReceipt(claimed), signal);
        if (!signal.aborted && output.trim() && output.length <= 16_000 && !containsTeamCredential(output))
          result = { state: "completed", output, usage };
      } finally {
        controller.abort();
        clearTimeout(timer);
      }
    }
  } catch {
    // Preserve usable reports. Never include provider diagnostics in chat.
  }
  await store.update(items => {
    const current = items.find(selected);
    if (current?.leadReturn?.state === "dispatched" && current.leadReturn.until === until)
      current.leadReturn = result;
  });
  return 0;
}
