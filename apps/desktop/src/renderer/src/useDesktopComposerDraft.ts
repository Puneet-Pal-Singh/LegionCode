import type { LocalLaunch } from "./useDesktopLocalPeer";
import { readDevicePreferences } from "@legioncode/client-ui";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  LocalTurnConfigurationSchema,
  type LocalTurnConfiguration,
  type LocalTurnConfigurationOptions,
} from "@legioncode/sdk";
import { DEFAULT_PRODUCT_MODE, DEFAULT_RUN_MODE, PRODUCT_MODES } from "@repo/shared-types";
import type { Thread, ThreadId, WorkspaceId } from "@repo/platform-protocol";

export interface DesktopComposerDraftValue {
  readonly input: string;
  readonly goal?: string;
  readonly mcpTools?: LocalTurnConfiguration["mcpTools"];
  readonly harnessChoice?: { harnessId: string; modelId: string; effort?: string };
  readonly configuration: LocalTurnConfiguration;
  readonly configurationTouched: boolean;
  readonly reasoning?: { readonly modelKey: string; readonly effort: NonNullable<LocalTurnConfiguration["reasoningEffort"]> };
}

type SubmittedDraft = { sent: string; raw: string; annotationIds: string[] };

// Retain only editable text and its intended CLI destination. Permissions,
// attachments, tool selections and execution state belong to the live view.
type SavedDraft = Pick<DesktopComposerDraftValue, "input" | "harnessChoice"> & {
  clear?: () => void;
};
type DraftScope = {
  drafts: Map<string, SavedDraft>;
  launches: Map<string, LocalLaunch>;
  key: string;
  threadId: ThreadId;
  workspaceId: WorkspaceId;
};
export const DesktopThreadDraftContext = createContext<DraftScope | null>(null);

export function useDesktopDraftScope(owner: string, grant: string | undefined, thread: Thread | null) {
  const session = useMemo(() => ({ owner, drafts: new Map<string, SavedDraft>(), launches: new Map<string, LocalLaunch>() }), [owner]);
  const threadId = thread?.id;
  const workspaceId = thread?.workspaceId;
  const scope = useMemo<DraftScope | null>(() => grant && workspaceId && threadId
    ? { drafts: session.drafts, launches: session.launches, key: JSON.stringify([workspaceId, grant, threadId]), threadId, workspaceId }
    : null, [session, grant, workspaceId, threadId]);
  return { owner: session.owner, scope };
}

export interface DesktopComposerDraftBinding {
  readonly value: DesktopComposerDraftValue;
  readonly outstanding?: { current: SubmittedDraft | null };
  settleAfterNavigation?(): void;
  update(update: (current: DesktopComposerDraftValue) => DesktopComposerDraftValue): void;
}

export interface DesktopComposerDraftTicket {
  readonly id: number;
  readonly draftId: number;
}

export interface DesktopComposerDraftHandoff {
  readonly id: number;
  readonly workspaceId: WorkspaceId;
  readonly threadId: ThreadId;
  readonly value: DesktopComposerDraftValue;
  consume(): void;
}

// The wire schema defaults missing execution intent to read-only. An editable
// draft starts in Build unless the current workspace only offers Plan.
export function desktopDraftMode(options: LocalTurnConfigurationOptions | null, saved: LocalTurnConfiguration | null) {
  if (options && !options.modes.includes("build")) return "plan" as const;
  return saved?.mode ?? DEFAULT_RUN_MODE;
}

export function createDesktopComposerDraft(
  configuration = LocalTurnConfigurationSchema.parse({ mode: DEFAULT_RUN_MODE, productMode: DEFAULT_PRODUCT_MODE }),
): DesktopComposerDraftValue {
  return { input: "", configuration: { ...configuration }, configurationTouched: false };
}

export function seedLocalDraft(current: DesktopComposerDraftValue,
  options: LocalTurnConfigurationOptions | null, mode: LocalTurnConfiguration["mode"]) {
  if (current.configurationTouched) return current;
  const { newChatAgent, newChatPermissions } = readDevicePreferences();
  const preferred = newChatPermissions === "default" ? DEFAULT_PRODUCT_MODE : newChatPermissions;
  const allowed = options?.productModesByMode?.[mode] ?? options?.productModes;
  const productMode = !allowed || allowed.includes(preferred) ? preferred : PRODUCT_MODES.ASK_ALWAYS;
  const harnessChoice = current.input ? current.harnessChoice : newChatAgent ?? undefined;
  if (current.configuration.mode === mode && current.configuration.productMode === productMode &&
      current.harnessChoice === harnessChoice) return current;
  return { ...current, harnessChoice, configuration: { ...current.configuration, mode, productMode } };
}

/** Volatile UI draft only. Canonical Thread creation stays with the SDK caller. */
export function useDesktopComposerDraft() {
  const [draft, setDraft] = useState(() => ({ id: 0, value: createDesktopComposerDraft() }));
  const currentDraft = useRef(draft);
  const nextTicketId = useRef(0);
  const pendingTicket = useRef<DesktopComposerDraftTicket | null>(null);
  const [transfer, setTransfer] = useState<Omit<DesktopComposerDraftHandoff, "consume"> | null>(null);

  const unbound = useMemo<DesktopComposerDraftBinding>(() => ({
    value: draft.value,
    update(update) {
      // A removed composer cannot repopulate a consumed draft through a late event.
      if (currentDraft.current.id !== draft.id) return;
      const value = update(currentDraft.current.value);
      if (value === currentDraft.current.value) return;
      const next = { id: draft.id, value };
      currentDraft.current = next;
      setDraft(next);
    },
  }), [draft]);

  const captureHandoff = useCallback((): DesktopComposerDraftTicket => {
    const ticket = { id: ++nextTicketId.current, draftId: currentDraft.current.id };
    pendingTicket.current = ticket;
    return ticket;
  }, []);

  const adoptCreatedThread = useCallback((
    ticket: DesktopComposerDraftTicket | null,
    thread: Pick<Thread, "id" | "workspaceId">,
    options: LocalTurnConfigurationOptions | null,
  ): boolean => {
    if (ticket && (pendingTicket.current !== ticket || ticket.draftId !== currentDraft.current.id)) return false;
    pendingTicket.current = null;
    // Sidebar creation with an existing selection has no welcome draft to move.
    const base = ticket ? currentDraft.current.value : createDesktopComposerDraft();
    const value = seedLocalDraft(base, options, desktopDraftMode(options, null));
    setTransfer(value.input.length > 0 || value.configurationTouched || value.mcpTools !== undefined ||
      value.harnessChoice || value.configuration.productMode !== DEFAULT_PRODUCT_MODE ? {
      id: ticket?.id ?? ++nextTicketId.current,
      workspaceId: thread.workspaceId,
      threadId: thread.id,
      value: { ...value, configuration: { ...value.configuration } },
    } : null);
    if (!ticket) return true;
    const next = { id: currentDraft.current.id + 1, value: createDesktopComposerDraft() };
    currentDraft.current = next;
    setDraft(next);
    return true;
  }, []);

  const cancelHandoff = useCallback(() => {
    pendingTicket.current = null;
    setTransfer(null);
    const next = { ...currentDraft.current, id: currentDraft.current.id + 1 };
    currentDraft.current = next;
    setDraft(next);
  }, []);

  const handoff = useMemo<DesktopComposerDraftHandoff | null>(() => transfer ? {
    ...transfer,
    consume: () => setTransfer((current) => current?.id === transfer.id ? null : current),
  } : null, [transfer]);

  const handoffFor = useCallback((thread: Pick<Thread, "id" | "workspaceId"> | null) =>
    thread && handoff?.workspaceId === thread.workspaceId && handoff.threadId === thread.id
      ? handoff
      : null,
  [handoff]);

  return {
    unbound,
    hasUnboundDraft: draft.value.input.length > 0 || draft.value.configurationTouched || draft.value.mcpTools !== undefined,
    captureHandoff,
    adoptCreatedThread,
    cancelHandoff,
    handoffFor,
  };
}

/** One exact SelectedConversation scope owns its draft across composer layouts. */
export function useDesktopThreadComposerDraft(input: {
  workspaceId: WorkspaceId;
  threadId: ThreadId;
  initialConfiguration: LocalTurnConfiguration | null;
  configurationOptions: LocalTurnConfigurationOptions | null;
  handoff?: DesktopComposerDraftHandoff | null;
}): DesktopComposerDraftBinding {
  const matchingHandoff = input.handoff?.workspaceId === input.workspaceId &&
    input.handoff.threadId === input.threadId ? input.handoff : null;
  const initialMode = desktopDraftMode(input.configurationOptions, input.initialConfiguration);
  // Default only fresh drafts. Keep explicit supervision and never silently
  // renew full access from a previous admission.
  const offered = input.configurationOptions?.productModesByMode?.[initialMode]
    ?? input.configurationOptions?.productModes;
  const previous = input.initialConfiguration?.productMode;
  const preferred = previous === PRODUCT_MODES.FULL_AGENT ? PRODUCT_MODES.ASK_ALWAYS
    : previous ?? DEFAULT_PRODUCT_MODE;
  const productMode = !offered || offered.includes(preferred) ? preferred : PRODUCT_MODES.ASK_ALWAYS;
  const owner = useContext(DesktopThreadDraftContext);
  // A queued side chat has its own handoff and must never borrow the main draft.
  const scope = owner?.threadId === input.threadId && owner.workspaceId === input.workspaceId ? owner : null;
  const [value, setValue] = useState<DesktopComposerDraftValue>(() => {
    if (matchingHandoff) return matchingHandoff.value;
    const fresh = createDesktopComposerDraft(LocalTurnConfigurationSchema.parse({ mode: initialMode, productMode }));
    const saved = scope?.drafts.get(scope.key);
    return saved ? { ...fresh, input: saved.input, harnessChoice: saved.harnessChoice } : fresh;
  });
  const current = useRef(value);
  const outstanding = useRef<SubmittedDraft | null>(null);
  const active = useRef(true);
  const edited = useRef(false);
  const adoptedHandoff = useRef(matchingHandoff?.id ?? null);
  const consumedHandoff = useRef<number | null>(null);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const update = useCallback((change: (draft: DesktopComposerDraftValue) => DesktopComposerDraftValue) => {
    if (!active.current) return;
    edited.current = true;
    const next = change(current.current);
    if (next === current.current) return;
    current.current = next;
    setValue(next);
  }, []);
  useLayoutEffect(() => {
    if (!matchingHandoff || consumedHandoff.current === matchingHandoff.id) return;
    consumedHandoff.current = matchingHandoff.id;
    if (adoptedHandoff.current !== matchingHandoff.id) {
      adoptedHandoff.current = matchingHandoff.id;
      if (!edited.current) {
        current.current = matchingHandoff.value;
        setValue(matchingHandoff.value);
      }
    }
    matchingHandoff.consume();
  }, [matchingHandoff]);
  useEffect(() => {
    if (!active.current || adoptedHandoff.current !== null || current.current.configurationTouched) return;
    if (current.current.configuration.mode === initialMode && current.current.configuration.productMode === productMode) return;
    const next = { ...current.current, configuration: { ...current.current.configuration, mode: initialMode, productMode } };
    current.current = next;
    setValue(next);
  }, [initialMode, productMode]);
  const retained = useMemo<SavedDraft | undefined>(() => {
    if (!scope || (!value.input && !value.harnessChoice)) return;
    const saved = scope.drafts.get(scope.key);
    return saved?.input === value.input && saved.harnessChoice === value.harnessChoice
      ? saved : { input: value.input, harnessChoice: value.harnessChoice };
  }, [scope, value.input, value.harnessChoice]);
  useLayoutEffect(() => {
    if (!scope) return;
    if (!retained) {
      scope.drafts.delete(scope.key);
      return;
    }
    scope.drafts.set(scope.key, retained);
    retained.clear = () => update(previous => previous.input === retained.input ? { ...previous, input: "" } : previous);
    return () => { delete retained.clear; };
  }, [scope, retained, update]);
  return useMemo(() => ({
    value, update, outstanding,
    settleAfterNavigation() {
      // A late accepted receipt can clear only the exact edit that was sent.
      // If the chat reopened, notify the new composer instead of the old one.
      if (active.current || !scope || !retained || scope.drafts.get(scope.key) !== retained) return;
      if (retained.clear) retained.clear();
      else if (retained.harnessChoice) scope.drafts.set(scope.key, { input: "", harnessChoice: retained.harnessChoice });
      else scope.drafts.delete(scope.key);
    },
  }), [value, update, scope, retained]);
}
