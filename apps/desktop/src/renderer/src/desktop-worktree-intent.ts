import type { Thread } from "@repo/platform-protocol";

export class WorktreeBlocked extends Error {}

export type WorktreeOrigin = Pick<Thread, "workspaceId" | "id">;

export function isWorktreeCommand(input: string) {
  return /^\s*\/worktree(?:\s|$)/i.test(input);
}

const sensitive = /(?:password|passwd|secret|token|api[ _-]?key|authorization|cookie|credentials?|private[ _-]?key|access[ _-]?key|session[ _-]?id|bearer\s+|\.env\b|\.ssh\b|-----BEGIN|(?:sk-|gh[pousr]_|github_pat_|glpat-|npm_|xox[baprs]-|AKIA|AIza|eyJ)[\w-]{8,}|:\/\/[^/\s]+@|[\w+/=-]{48,})/i;

export function worktreeTask(input: string) {
  const task = /^\/worktree\s+([\s\S]+)$/.exec(input.trim())?.[1]?.trim();
  if (!task || task.length > 24000)
    throw new WorktreeBlocked("Use /worktree followed by a task of up to 24,000 characters.");
  if (sensitive.test(task.normalize("NFKC")) || /[\p{Cf}]/u.test(task))
    throw new WorktreeBlocked("Remove sensitive or hidden text before creating a worktree task.");
  return task;
}

async function fingerprint(parts: readonly unknown[]) {
  const bytes = new TextEncoder().encode(JSON.stringify(parts));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

// A one-shot Send guard, never evidence of admission. Only saved history can
// confirm a start. Keep prompts, account details and grants out of storage.
export async function worktreeIntent(parent: WorktreeOrigin, task: string, userId: Thread["userId"]) {
  const key = await fingerprint([userId, parent.workspaceId, parent.id, task]);
  return {
    check: () => transact(key),
    prepare: async (target: readonly unknown[]) => transact(key, await fingerprint(target), "prepare"),
    async claim(target: readonly unknown[]) {
      const reviewed = await fingerprint(target);
      const claim = "claimed/" + crypto.randomUUID();
      await transact(key, reviewed, "claim", claim);
      // Only this claimant can restore its own unsubmitted reservation.
      return () => transact(key, reviewed, "restore", claim);
    },
  };
}

async function transact(key: string, target?: string, action: "check" | "prepare" | "claim" | "restore" = "check", claim?: string) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("desktop-worktree-intents", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("requests");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("requests", "readwrite", { durability: "strict" });
      const store = tx.objectStore("requests");
      const read = store.get(key);
      let reason: string | undefined;
      read.onsuccess = () => {
        if (action === "restore") {
          if (claim && target && read.result === claim) store.put(target, key);
          else reason = "Launch status changed. Check the linked chat before retrying.";
        } else if (read.result === "claimed" || (typeof read.result === "string" && read.result.startsWith("claimed/"))) {
          reason = "This task may already have started. Check the worktree chat’s saved history.";
        } else if (action === "claim") {
          if (!claim || !target || read.result !== target) reason = "Task, worktree or model changed. Restore the reviewed command and target.";
          else store.put(claim, key);
        } else if (read.result !== undefined) {
          reason = "Open the linked worktree chat. If its draft is empty, enter the same /worktree task in Build with the original model and Ask Always.";
        } else if (action === "prepare") {
          store.add(target, key);
        }
      };
      tx.onabort = () => reject(tx.error);
      tx.oncomplete = () => reason ? reject(new WorktreeBlocked(reason)) : resolve();
    });
  } finally {
    db.close();
  }
}
