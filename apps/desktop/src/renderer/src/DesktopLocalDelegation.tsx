import { ThreadIdSchema, WorkspaceIdSchema, type LocalWorkspaceGrant, type Thread } from "@repo/platform-protocol";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { PRODUCT_MODES } from "@repo/shared-types";
import { createDesktopComposerDraft, type DesktopComposerDraftValue } from "./useDesktopComposerDraft";
import { z } from "zod";

const target = z.object({ workspaceId: WorkspaceIdSchema, id: ThreadIdSchema });
const relation = z.object({ parent: target, child: target })
  .refine(({ parent, child }) => parent.workspaceId !== child.workspaceId && parent.id !== child.id);
type Relation = z.infer<typeof relation>;

// Navigation only, in the Desktop profile's partition. Never store prompts,
// grants or execution state. Opening either end still requires project access.
async function localDelegations(add?: Relation): Promise<Relation[]> {
  const link = add && relation.parse(add);
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("local-delegations", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("links", { keyPath: "child.id" });
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  try {
    return await new Promise<Relation[]>((resolve, reject) => {
      const tx = db.transaction("links", link ? "readwrite" : "readonly");
      const store = tx.objectStore("links");
      if (link) store.add(link);
      const rows = store.getAll();
      tx.onabort = () => reject(tx.error);
      tx.oncomplete = () => {
        const parsed = relation.array().safeParse(rows.result);
        if (parsed.success) resolve(parsed.data);
        else reject(parsed.error);
      };
    });
  } finally {
    db.close();
  }
}

function matches(a: Relation["parent"], b: Relation["parent"]) {
  return a.id === b.id && a.workspaceId === b.workspaceId;
}

export interface LocalDelegationJob {
  parent: Thread;
  readDraft: () => DesktopComposerDraftValue;
  task: string;
}

export function isDelegatedWorktree(source: LocalWorkspaceGrant | null, granted: LocalWorkspaceGrant) {
  return source?.repositoryIdentity && granted.readiness === "ready" &&
    granted.workspaceId !== source.workspaceId && granted.repositoryIdentity === source.repositoryIdentity &&
    granted.capabilities.includes("git") && /^legioncode\/worktree-[a-f0-9]{32}$/.test(granted.branch ?? "");
}

export function childBuildDraft(input: string): DesktopComposerDraftValue {
  const fresh = createDesktopComposerDraft();
  return {
    ...fresh, input, configurationTouched: true,
    configuration: { ...fresh.configuration, mode: "build", productMode: PRODUCT_MODES.ASK_ALWAYS },
  };
}

export function useLocalDelegations() {
  const [links, setLinks] = useState<Relation[] | null>(null);
  const pendingTasks = useRef(new Map<string, string>());
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    void localDelegations().then(rows => { if (current) setLinks(rows); },
      () => { if (current) setFailed(true); });
    return () => { current = false; };
  }, []);
  return {
    links, failed, pendingTasks: pendingTasks.current,
    async record(parent: Thread, child: Thread) {
      const link = relation.parse({ parent, child });
      try {
        setLinks(await localDelegations(link));
      } catch (error) {
        setLinks(rows => [...(rows ?? []), link]);
        throw error;
      }
    },
  };
}

export interface LocalDelegationControls {
  recoveredTask?: string;
  links: Relation[] | null;
  failed: boolean;
  threads: readonly Thread[];
  open(id: Thread["id"], draft: DesktopComposerDraftValue): void;
  delegate?: (task: string, readDraft: () => DesktopComposerDraftValue) => void;
}

export function DesktopLocalDelegation({ controls, thread, draft, disabled }: {
  controls: LocalDelegationControls;
  thread: Thread;
  draft: DesktopComposerDraftValue;
  disabled?: string;
}) {
  const latestDraft = useRef(draft);
  useLayoutEffect(() => { latestDraft.current = draft; }, [draft]);
  const [editing, setEditing] = useState(!!controls.recoveredTask);
  const [task, setTask] = useState(controls.recoveredTask ?? "");
  const { links, failed, threads, delegate } = controls;
  if (failed) return <p role="alert">Subagent links are unavailable. Open saved chats from Projects.</p>;
  if (!links) return null;
  const parent = links.find(link => matches(link.child, thread))?.parent;
  const children = links.filter(link => matches(link.parent, thread));
  if (!parent && !children.length && !delegate && !editing) return null;

  function jump(to: Relation["parent"], label: string) {
    const chat = threads.find(item => matches(item, to));
    const activity = chat?.activity;
    const status = activity && ("outcome" in activity ? activity.outcome :
      activity.blocking === "waiting_for_approval" ? "approval needed" :
      activity.blocking === "waiting_for_user_input" ? "input needed" : "running");
    return <button key={to.id} type="button" disabled={!!disabled || !chat}
      title={disabled ?? (chat ? chat.title : "Restore this project in Projects to open the chat.")}
      className="max-w-64 truncate hover:underline disabled:opacity-60" onClick={() => controls.open(to.id, draft)}>
      {label} · {chat?.title ?? "Unavailable"}{status && " · " + status}
    </button>;
  }

  return <div className="mb-2 space-y-2 text-xs text-zinc-400">
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      {parent && jump(parent, "Parent")}
      {children.map(link => jump(link.child, "Subagent"))}
      {!parent && (delegate || editing) && <button type="button" aria-expanded={editing}
        className="hover:text-zinc-100 disabled:opacity-60" title={disabled}
        disabled={!!disabled} onClick={() => setEditing(!editing)}>
        {editing ? "Close delegation" : "Delegate to subagent"}
      </button>}
    </div>
    {editing && <div className="space-y-2 rounded-lg border border-white/10 p-3">
      <p>Start from the current commit in a separate worktree. Review the model and send from the new Build chat.</p>
      <textarea aria-label="Subagent task" placeholder="Describe the task and how to verify it"
        className="w-full rounded-md bg-black/20 p-2 text-sm text-zinc-100" rows={3}
        disabled={!!disabled} value={task} onChange={event => setTask(event.target.value)} />
      <button type="button" className="rounded-md bg-white/10 px-3 py-2 text-zinc-100 disabled:opacity-50"
        disabled={!!disabled || !delegate || !task.trim()} onClick={() => delegate?.(task.trim(), () => latestDraft.current)}>
        Create worktree and review task
      </button>
    </div>}
  </div>;
}
