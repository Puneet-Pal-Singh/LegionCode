import { onboardingSkill } from "@legioncode/sdk/cloud-skills";
import { LivePermissionControl, useTurnControls } from "./TurnControls.js";
import { useSummaryComposer } from "../workspace/SummaryContent.js";
import type { ComposerCommand, ComposerSources } from "./composerCompletions.js";
import { ComposerSuggestions } from "./ComposerSuggestions.js";
import { useSkillPicker } from "./SkillPicker.js";
import { useRef, useEffect, useLayoutEffect, useId, useMemo, useState, useDeferredValue, type ReactNode } from "react";
import { ComposerSnapshot, useComposerSnapshot } from "../harness/composerHandoff.js";
import { useDevicePreference } from "../settings/devicePreferences.js";
import { motion } from "framer-motion";
import {
  X,
  Paperclip,
  FileText,
  Folder,
  FileCode2,
  Info,
  ListTodo,
  TerminalSquare,
} from "lucide-react";
import {
  DEFAULT_RUN_MODE,
  type ProductMode,
  type RunMode,
} from "@repo/shared-types";
import {
  applyFileMention,
  createFileMentionSearch,
  findActiveFileMention,
  getPreferredMentionPath,
} from "./fileMentions.js";
import {
  CHAT_IMAGE_MIME_TYPES,
  hasUnknownFileType,
  type ChatSubmitAttachments,
} from "./chatImageAttachments.js";
import { ChatImageAttachmentStrip } from "./ChatImageAttachmentStrip.js";
import { ChatImageDropOverlay } from "./ChatImageDropOverlay.js";
import { useChatImageAttachmentDraft, type ChatImageAttachmentDraftBinding } from "./useChatImageAttachmentDraft.js";
import { useChatComposerTextareaAutosize } from "./useChatComposerTextareaAutosize.js";
import type { ReviewCommentContext, ReviewCommentDraft } from "../review/reviewComments.js";
import { getReviewCommentDisplayLabel } from "../review/reviewComments.js";
import type { ContextBudgetSnapshot, UsageCostSnapshot } from "@legioncode/sdk";
import {
  ChatComposerContextControl,
  ChatComposerPermissionControl,
  ChatComposerToolbar,
} from "./ChatComposerStatusControls.js";
import { MarkdownMessageContent } from "./chat-message/MessageContent.js";
import {
  resolveComposerKeyboardAction,
  type ComposerDelivery,
  type ComposerPreferences,
} from "./conversation/composer-keyboard.js";
import { ComposerSubmitControls } from "./conversation/ComposerSubmitControls.js";

const IDLE_SWITCH_WARNING =
  "Changing models mid-conversation will degrade performance.";
const ACTIVE_RUN_SWITCH_WARNING = "Stop the current run before changing mode.";
const WARNING_AUTO_DISMISS_MS = 4000;
const BUILD_PLACEHOLDER = "Ask LegionCode anything, @ for files";
const PLAN_PLACEHOLDER = "What should we plan?";

export interface ChatInputBarProps extends ComposerSources {
  /** New-chat welcome controls, rendered below the input surface. */
  workspaceBar?: ReactNode;
  /** Host-provided draft context that should be submitted with the message. */
  draftContext?: ReactNode;
  hasDraftContent?: boolean;
  placeholder?: string;
  imageDraft?: ChatImageAttachmentDraftBinding;
  composerPreferences?: ComposerPreferences;
  isHidden?: boolean;
  /** False only when this entire host view is inactive, not while an approval is shown. */
  viewActive?: boolean;
  submissionUnavailableReason?: string;
  showSubmissionUnavailableNotice?: boolean;
  attachmentsAvailable?: boolean;
  attachmentsUnavailableReason?: string;
  renderModelPicker?: (onModelSwitchWarning: () => void) => ReactNode;
  providerNotice?: ReactNode;
  providerQuota?: ReactNode;
  showContextWindowUsage?: boolean;
  input: string;
  inputReadOnly?: boolean;
  /** Only collapse the unchanged request produced by an explicit Cloud setup action. */
  setupRequest?: boolean;
  onChange: (value: string) => void;
  onSubmit: (
    attachments?: ChatSubmitAttachments,
    delivery?: ComposerDelivery,
  ) => boolean | void | Promise<boolean | void>;
  onFollowUpSubmit?: (
    attachments: ChatSubmitAttachments | undefined,
    delivery: ComposerDelivery,
  ) => boolean | void | Promise<boolean | void>;
  canResume?: boolean;
  onResume?: () => Promise<boolean>;
  reviewComments?: readonly (ReviewCommentContext | ReviewCommentDraft)[];
  onRemoveReviewComment?: (commentId: string) => void;
  reviewCommentError?: string | null;
  onStop?: () => void;
  canStop?: boolean;
  isLoading?: boolean;
  sessionId: string;
  mode?: RunMode;
  availableModes?: readonly RunMode[];
  onModeChange?: (mode: RunMode) => void;
  repoTree?: Array<{ path: string; type: string; sha?: string }>;
  isLoadingRepoTree?: boolean;
  repoTreeError?: string | null;
  repoTreeNotice?: string | null;
  onOpenMcp?: () => void;
  onFileMentionQueryChange?: (query: string | null) => void;
  onOpenToolSettings?: (section: "mcp" | "skills") => void;
  retryRepoTree?: () => void;
  layout?: "docked" | "hero";
  contextBudget?: ContextBudgetSnapshot | null;
  usage?: UsageCostSnapshot | null;
  onCompact?: () => void;
  onContextOpen?: () => void;
  permissionMode?: ProductMode;
  availablePermissionModes?: readonly ProductMode[];
  permissionEnvironment?: "hosted" | "local";
  onPermissionModeChange?: (mode: ProductMode) => void;
}

export function ChatInputBar(props: ChatInputBarProps) {
  return props.imageDraft
    ? <ChatInputBarView {...props} imageDraft={props.imageDraft} />
    : <OwnedImageDraftInputBar {...props} />;
}

function OwnedImageDraftInputBar(props: ChatInputBarProps) {
  const imageDraft = useChatImageAttachmentDraft(!props.isHidden && (props.attachmentsAvailable ?? true), [], {
    scopeKey: props.sessionId, viewActive: props.viewActive,
  });
  return <ChatInputBarView {...props} imageDraft={imageDraft} />;
}

function ChatInputBarView({
  setupRequest,
  workspaceBar,
  draftContext,
  hasDraftContent = Boolean(draftContext),
  placeholder,
  imageDraft,
  composerPreferences = {
    plainTextComposer: true,
    sendShortcut: "enter",
    followUpBehavior: "steer",
  },
  renderModelPicker,
  providerNotice,
  providerQuota,
  showContextWindowUsage = true,
  input,
  inputReadOnly = false,
  onChange,
  onSubmit,
  onFollowUpSubmit,
  canResume = false,
  onResume,
  isHidden = false,
  viewActive = true,
  submissionUnavailableReason,
  showSubmissionUnavailableNotice = true,
  attachmentsAvailable = true,
  attachmentsUnavailableReason,
  reviewComments = [],
  onRemoveReviewComment,
  reviewCommentError = null,
  onStop,
  canStop = false,
  isLoading = false,
  sessionId,
  mode = DEFAULT_RUN_MODE,
  onModeChange,
  availableModes,
  repoTree = [],
  isLoadingRepoTree = false,
  repoTreeError = null,
  repoTreeNotice = null,
  cloudSkillsEnabled, loadSkills, loadMcpTools, onAttachMcpTool, composerCommands, onOpenMcp,
  onFileMentionQueryChange,
  retryRepoTree,
  layout = "docked",
  contextBudget = null,
  usage = null,
  onCompact,
  onOpenToolSettings,
  onContextOpen,
  permissionMode,
  availablePermissionModes,
  permissionEnvironment,
  onPermissionModeChange,
}: Omit<ChatInputBarProps, "imageDraft"> & { imageDraft: ChatImageAttachmentDraftBinding }) {
  const spellcheck = useDevicePreference("spellcheck");
  const surfaceRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const pendingCaret = useRef<{ value: string; position: number } | null>(null);
  const [composing, setComposing] = useState(false);
  const [hasSelection, setHasSelection] = useState(false);
  const [isFocused, setIsFocused] = useState(false);
  const submissionRequest = useRef<symbol | null>(null);
  const followUpRequest = useRef<symbol | null>(null);
  const [unconfirmedFollowUp, setUnconfirmedFollowUp] = useState(false);
  const [sendingFollowUp, setSendingFollowUp] = useState(false);
  useLayoutEffect(() => {
    submissionRequest.current = null;
    followUpRequest.current = null;
    setUnconfirmedFollowUp(false);
    setSendingFollowUp(false);
  }, [sessionId]);
  const unavailableDescriptionId = useId();
  const planDescriptionId = useId();
  useLayoutEffect(() => imageDraft.bindCapture(!isHidden && attachmentsAvailable, viewActive),
    [imageDraft.bindCapture, isHidden, attachmentsAvailable, viewActive]);
  const [cursorPosition, setCursorPosition] = useState(0);
  const [highlightedFileIndex, setHighlightedFileIndex] = useState(0);
  const [switchWarningMessage, setSwitchWarningMessage] = useState<
    string | null
  >(null);
  const [switchWarningTick, setSwitchWarningTick] = useState(0);
  const [dismissedMentionKey, setDismissedMentionKey] = useState<string | null>(
    null,
  );
  const [mentionNavigationKey, setMentionNavigationKey] = useState<
    string | null
  >(null);
  const [expandedReviewCommentId, setExpandedReviewCommentId] = useState<
    string | null
  >(null);
  const hasImageAttachments = imageDraft.attachments.length > 0;
  const [expandedSetup, setExpandedSetup] = useState<string>();
  const collapsedSetup = setupRequest && expandedSetup !== sessionId;
  const hasInput = input.trim().length > 0;
  const hasReviewComments = reviewComments.length > 0;
  const unavailableReason = submissionUnavailableReason ??
    (hasImageAttachments && !attachmentsAvailable
      ? attachmentsUnavailableReason
      : undefined);
  // Hosts may omit passive delivery/readiness copy without weakening Send.
  // A draft's incompatible attachments remain actionable and visible.
  const visibleUnavailableReason = showSubmissionUnavailableNotice
    ? unavailableReason
    : hasImageAttachments && !attachmentsAvailable
      ? attachmentsUnavailableReason
      : undefined;
  const submissionAvailable = !imageDraft.isReading && !submissionUnavailableReason &&
    (attachmentsAvailable || !hasImageAttachments);
  const canSubmit = submissionAvailable && (hasInput || hasReviewComments || hasImageAttachments || hasDraftContent);
  const shouldShowStop = canStop && onStop !== undefined;
  const owner = useTurnControls();
  const isComposerActiveRun = isLoading || canStop || shouldShowStop;
  const canSendMessage = canSubmit && !isComposerActiveRun;
  const modifierShortcutLabel =
    typeof navigator !== "undefined" &&
    /Mac|iPhone|iPad/.test(navigator.platform)
      ? "⌘+Enter"
      : "Ctrl+Enter";
  const isPlanMode = mode === "plan";
  const nextMode = isPlanMode ? "build" : "plan";
  const canSwitchMode = Boolean(onModeChange) && !isComposerActiveRun && !inputReadOnly &&
    !isHidden && viewActive && (!availableModes || availableModes.includes(nextMode));
  useSummaryComposer(viewActive && !isHidden && (!isComposerActiveRun || onFollowUpSubmit) ? {
    addOutput: !inputReadOnly && !setupRequest ? () => {
      const next = (input ? input + "\n\n" : "") + "Create an output file for ";
      onChange(next);
      const field = textareaRef.current;
      requestAnimationFrame(() => {
        if (!field?.isConnected || field.value !== next) return;
        field.focus();
        field.setSelectionRange(next.length, next.length);
      });
    } : undefined,
    addSource: !inputReadOnly && attachmentsAvailable ? () => imageInputRef.current?.click() : undefined,
  } : null);
  const composerSnapshot = useComposerSnapshot(sessionId, input, viewActive && !isHidden && !isComposerActiveRun, onChange);
  const canSuggest = isFocused && viewActive && !isHidden && !composing && !hasSelection;
  const activeMention = useMemo(
    () => findActiveFileMention(input, cursorPosition),
    [input, cursorPosition],
  );
  const activeMentionKey = activeMention
    ? `${activeMention.start}:${activeMention.end}:${activeMention.query}`
    : null;
  const filePickerListId = `chat-input-file-picker-${sessionId}`;
  const shouldShowFilePicker =
    canSuggest && activeMention !== null && dismissedMentionKey !== activeMentionKey;
  const searching = shouldShowFilePicker && !isHidden;
  const suggestions = useMemo(() => {
    if (!searching) return null;
    const entries = new Map<string, (typeof repoTree)[number]>();
    const paths = repoTree.map(entry => {
      if (!entries.has(entry.path)) entries.set(entry.path, entry);
      return entry.path;
    });
    return { entries, paths, search: createFileMentionSearch(paths) };
  }, [repoTree, searching]);
  const suggestedFiles = useMemo(
    () => suggestions?.search(activeMention?.query ?? "", 40) ?? [],
    [suggestions, activeMention?.query],
  );
  const suggestedEntries = suggestions
    ? suggestedFiles.map(path => suggestions.entries.get(path)!)
    : [];
  useEffect(() => { onFileMentionQueryChange?.(!isHidden && shouldShowFilePicker ? activeMention?.query ?? null : null); }, [isHidden, shouldShowFilePicker, activeMention?.query, onFileMentionQueryChange]);
  const canCompactContext =
    Boolean(onCompact) && !hasImageAttachments && !imageDraft.isReading &&
    contextBudget !== null &&
    contextBudget.utilizationPercent >= contextBudget.warningThresholdPercent;
  const highlightedSuggestionIndex =
    suggestedEntries.length === 0
      ? 0
      : Math.min(
          mentionNavigationKey === activeMentionKey ? highlightedFileIndex : 0,
          suggestedEntries.length - 1,
        );
  const activeSuggestionId =
    shouldShowFilePicker && suggestedEntries[highlightedSuggestionIndex]
      ? `${filePickerListId}-option-${highlightedSuggestionIndex}`
      : undefined;
  useChatComposerTextareaAutosize(textareaRef, input, hasInput, isHidden || Boolean(collapsedSetup));

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea || document.activeElement !== textarea) {
      return;
    }

    const liveSelectionStart = textarea.selectionStart;
    if (
      typeof liveSelectionStart === "number" &&
      liveSelectionStart !== cursorPosition
    ) {
      setCursorPosition(liveSelectionStart);
    }
  }, [input, cursorPosition]);

  useLayoutEffect(() => {
    const pending = pendingCaret.current;
    pendingCaret.current = null;
    if (pending && textareaRef.current?.value === pending.value) {
      textareaRef.current.setSelectionRange(pending.position, pending.position);
    }
  });

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (composing || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) {
      return;
    }

    if (picker.handle(e)) return;
    if (e.key === "Tab" && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey &&
        !picker.listId && !shouldShowFilePicker && canSwitchMode) {
      e.preventDefault();
      if (!e.repeat) handleModeChange(nextMode);
      return;
    }
    if (shouldShowFilePicker) {
      if (e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey &&
          (isLoadingRepoTree || repoTreeError || e.repeat)) {
        e.preventDefault();
        if (repoTreeError && !e.repeat) retryRepoTree?.();
        return;
      }
      if (e.key === "ArrowDown" && suggestedFiles.length > 0) {
        e.preventDefault();
        setMentionNavigationKey(activeMentionKey);
        setHighlightedFileIndex(
          (highlightedSuggestionIndex + 1) % suggestedFiles.length,
        );
        return;
      }

      if (e.key === "ArrowUp" && suggestedFiles.length > 0) {
        e.preventDefault();
        setMentionNavigationKey(activeMentionKey);
        setHighlightedFileIndex(
          (highlightedSuggestionIndex + suggestedFiles.length - 1) % suggestedFiles.length,
        );
        return;
      }

      if (
        (e.key === "Enter" || e.key === "Tab") &&
        suggestedFiles.length > 0 &&
        !e.shiftKey &&
        !(e.key === "Enter" && (e.metaKey || e.ctrlKey))
      ) {
        e.preventDefault();
        const selectedPath =
          suggestedFiles[highlightedSuggestionIndex] ?? suggestedFiles[0];
        if (selectedPath) {
          selectSuggestedFile(selectedPath);
        }
        return;
      }

      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setDismissedMentionKey(activeMentionKey);
        return;
      }
    }

    const keyboardAction = resolveComposerKeyboardAction({
      key: e.key,
      shiftKey: e.shiftKey,
      metaKey: e.metaKey,
      ctrlKey: e.ctrlKey,
      altKey: e.altKey,
      isComposing: e.nativeEvent.isComposing,
      isActive: isComposerActiveRun,
      preferences: composerPreferences,
    });
    if (keyboardAction.type === "submit") {
      if (e.repeat) {
        e.preventDefault();
        return;
      }
      if (!submissionAvailable) {
        e.preventDefault();
        return;
      }
      if (
        isComposerActiveRun &&
        input.trim() === "/compact" &&
        canCompactContext
      ) {
        e.preventDefault();
        onCompact?.();
        return;
      }
      e.preventDefault();
      if (isComposerActiveRun && (!onFollowUpSubmit || hasReviewComments)) return;
      if (
        !isComposerActiveRun &&
        input.trim() === "/compact" &&
        canCompactContext
      ) {
        void submitComposer();
        return;
      }
      if (isComposerActiveRun ? canSubmit : canSendMessage) {
        void submitComposer(keyboardAction.delivery);
      }
    }
  };

  const submitComposer = async (delivery?: ComposerDelivery) => {
    if (!submissionAvailable || !imageDraft.canDetach()) return;
    if (followUpRequest.current || (delivery && !onFollowUpSubmit) || (!delivery && submissionRequest.current)) return;
    if (hasImageAttachments && hasReviewComments) {
      imageDraft.reportError(
        "Remove image attachments before sending selected review comments.",
      );
      return;
    }
    // Hold the send slot through acknowledgement, including image-only
    // submissions where detaching the preview immediately empties the draft.
    setUnconfirmedFollowUp(false);
    const request = Symbol();
    if (!delivery) submissionRequest.current = request;
    else {
      followUpRequest.current = request;
      setSendingFollowUp(true);
    }
    const detachedImages = hasImageAttachments
      ? imageDraft.detachForSubmit()
      : [];
    try {
      const attachments =
        detachedImages.length > 0
          ? { imageAttachments: detachedImages }
          : undefined;
      const submitted = delivery
        ? await onFollowUpSubmit?.(attachments, delivery)
        : await onSubmit(attachments);
      if (followUpRequest.current === request && submitted === false) {
        setUnconfirmedFollowUp(true);
      }
      if (detachedImages.length > 0) {
        imageDraft.settleDetached(detachedImages, submitted !== false);
      }
    } catch (error) {
      if (detachedImages.length > 0) {
        imageDraft.settleDetached(detachedImages, false);
      }
      imageDraft.reportError(
        error instanceof Error ? error.message : "Message could not be sent.",
      );
    } finally {
      if (submissionRequest.current === request) submissionRequest.current = null;
      if (followUpRequest.current === request) {
        followUpRequest.current = null;
        setSendingFollowUp(false);
      }
    }
  };

  useEffect(() => {
    if (!switchWarningMessage) {
      return;
    }

    const timeoutId = window.setTimeout(() => {
      setSwitchWarningMessage(null);
    }, WARNING_AUTO_DISMISS_MS);

    return () => {
      window.clearTimeout(timeoutId);
    };
  }, [switchWarningMessage, switchWarningTick]);

  const showSwitchWarning = (message: string) => {
    setSwitchWarningMessage(message);
    setSwitchWarningTick((value) => value + 1);
  };

  const guardActiveRunSwitch = () => {
    if (!isComposerActiveRun) {
      return false;
    }
    showSwitchWarning(ACTIVE_RUN_SWITCH_WARNING);
    return true;
  };

  const handleModeChange = (nextMode: RunMode) => {
    if (guardActiveRunSwitch()) {
      return;
    }
    if (availableModes && !availableModes.includes(nextMode)) return;
    onModeChange?.(nextMode);
  };

  const commands: ComposerCommand[] = [...(composerCommands ?? [])];
  if (canCompactContext && onCompact) {
    commands.push({ name: "compact", description: "Compact the active conversation", run: onCompact });
  }
  if (onContextOpen) commands.push({ name: "usage-limits", description: "Show usage and context limits", run: onContextOpen });
  if (onOpenMcp || onOpenToolSettings) commands.push({
    name: "mcp", description: "Browse MCP servers and tools", run: onOpenMcp ?? (() => onOpenToolSettings?.("mcp")),
  });
  if (onOpenToolSettings) commands.push({
    name: "skills", description: "Manage skills", run: () => onOpenToolSettings("skills"),
  });
  if (canSwitchMode) {
    commands.push({
      name: nextMode, description: isPlanMode ? "Switch to Build mode" : "Switch to Plan mode",
      run: () => handleModeChange(nextMode),
    });
    if (isPlanMode && /^\/[a-z]*$/iu.test(input) && !hasImageAttachments && !hasReviewComments && !hasDraftContent) {
      commands.push({
        name: "implement", description: "Switch to Build and draft a request to implement the plan",
        run: () => {
          const request = "Implement the plan from this chat. Recheck the workspace first.";
          handleModeChange("build");
          pendingCaret.current = { value: request, position: request.length };
          onChange(request);
          setCursorPosition(request.length);
        },
      });
    }
  }
  const effectivePlaceholder = placeholder ?? (isPlanMode ? PLAN_PLACEHOLDER : [
    BUILD_PLACEHOLDER, cloudSkillsEnabled || loadSkills ? "$ for skills" : loadMcpTools ? "$ for tools" : null,
    commands.length ? "/ for commands" : null,
  ].filter(Boolean).join(", "));
  const picker = useSkillPicker(
    { cloudSkillsEnabled, loadSkills, loadMcpTools, onAttachMcpTool, composerCommands: commands },
    surfaceRef, sessionId, input, cursorPosition, canSuggest && !shouldShowFilePicker,
    (value, position) => {
      pendingCaret.current = { value, position };
      onChange(value);
      setCursorPosition(position);
    },
  );

  const selectSuggestedFile = (filePath: string) => {
    if (!activeMention) {
      return;
    }

    const insertedPath = getPreferredMentionPath(
      filePath,
      suggestions?.paths ?? [],
    );
    const { nextValue, nextCaret } = applyFileMention(
      input,
      activeMention,
      filePath,
      insertedPath,
    );
    onChange(nextValue);
    setDismissedMentionKey(null);
    setMentionNavigationKey(null);
    setCursorPosition(nextCaret);
    requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      if (!textarea) {
        return;
      }
      textarea.focus();
      textarea.setSelectionRange(nextCaret, nextCaret);
    });
  };

  const syncCursorPosition = () => {
    const field = textareaRef.current;
    setHasSelection(field?.selectionStart !== field?.selectionEnd);
    setCursorPosition(field?.selectionStart ?? input.length);
  };

  const livePermission = owner && (
    <LivePermissionControl key={JSON.stringify(owner.scope)}
      owner={owner} availableModes={availablePermissionModes} />
  );
  const modelPicker = renderModelPicker && !isHidden && (
    <ComposerSnapshot.Provider value={composerSnapshot}>
      {renderModelPicker(() => {
        if (!isComposerActiveRun) showSwitchWarning(IDLE_SWITCH_WARNING);
      })}
    </ComposerSnapshot.Provider>
  );

  return (
    <>
      {switchWarningMessage ? (
        <motion.div
          initial={{ opacity: 0, y: -12, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: 0.2 }}
          className="fixed left-1/2 top-4 z-[90] -translate-x-1/2 px-4"
          aria-live="polite"
          aria-atomic="true"
        >
          <div
            role="status"
            className="ui-surface-popover flex items-center gap-3 px-4 py-2 text-sm text-zinc-100"
          >
            <span>{switchWarningMessage}</span>
            <button
              type="button"
              onClick={() => setSwitchWarningMessage(null)}
              className="rounded p-0.5 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
              aria-label="Dismiss model switch warning"
            >
              <X size={14} />
            </button>
          </div>
        </motion.div>
      ) : null}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!submissionAvailable) return;
          if (
            isComposerActiveRun &&
            input.trim() === "/compact" &&
            canCompactContext
          ) {
            onCompact?.();
            return;
          }
          if (isComposerActiveRun && (!onFollowUpSubmit || hasReviewComments))
            return;
          if (isComposerActiveRun ? canSubmit : canSendMessage) {
            void submitComposer(
              isComposerActiveRun
                ? composerPreferences.followUpBehavior
                : undefined,
            );
          }
        }}
        className={
          layout === "hero"
            ? "relative w-full lc-chat-width mx-auto"
            : "relative w-full lc-chat-width mx-auto pb-3"
        }
      >
        {picker.popup}
        {shouldShowFilePicker ? (
          <ComposerSuggestions anchor={surfaceRef} id={filePickerListId} label="Repository files"
            activeId={activeSuggestionId} loading={isLoadingRepoTree}>
              {repoTreeNotice && !isLoadingRepoTree && !repoTreeError ? <div role="status" className="px-3 py-2 text-[11px] text-amber-200">{repoTreeNotice}</div> : null}
              {isLoadingRepoTree ? (
                <div className="px-3 py-4 text-[11px] text-zinc-500">
                  Loading repository files...
                </div>
              ) : repoTreeError ? (
                <div className="flex items-center justify-between gap-3 px-3 py-4 text-[11px] text-amber-200" role="alert">
                  <span>{repoTreeError}</span>
                  {retryRepoTree ? (
                    <button type="button" onClick={retryRepoTree} className="shrink-0 text-blue-300 hover:text-blue-200">
                      Retry
                    </button>
                  ) : null}
                </div>
              ) : suggestedEntries.length === 0 ? (
                <div className="px-3 py-4 text-[11px] text-zinc-500">
                  No files match{" "}
                  <span className="font-medium text-zinc-200">
                    @{activeMention?.query ?? ""}
                  </span>
                </div>
              ) : (
                suggestedEntries.map((entry, index) => {
                  const lastSlashIndex = entry.path.lastIndexOf("/");
                  const directory =
                    lastSlashIndex >= 0
                      ? entry.path.slice(0, lastSlashIndex)
                      : "";
                  const Icon = getSuggestionIcon(entry.path, entry.type);

                  return (
                    <button
                      key={entry.path}
                      id={`${filePickerListId}-option-${index}`}
                      type="button"
                      role="option"
                      aria-selected={index === highlightedSuggestionIndex}
                      tabIndex={-1}
                      title={entry.path}
                      onClick={() => selectSuggestedFile(entry.path)}
                    >
                      <div className="flex h-5 w-5 shrink-0 items-center justify-center">
                        <Icon
                          size={15}
                          strokeWidth={1.9}
                          className={getSuggestionIconClass(
                            entry.path,
                            entry.type,
                          )}
                        />
                      </div>
                      <bdi className="max-w-[70%] shrink-0 truncate font-medium">
                        {entry.path.slice(lastSlashIndex + 1)}
                      </bdi>
                      {directory && <bdi className="min-w-0 truncate text-zinc-400">{directory}</bdi>}
                    </button>
                  );
                })
              )}
          </ComposerSuggestions>
        ) : null}
        <div
          ref={surfaceRef}
          data-testid="chat-composer-drop-zone"
          onDragOver={(event) => {
            if (attachmentsAvailable) imageDraft.handleDragOver(event);
            else if (event.dataTransfer.types.includes("Files")) event.preventDefault();
          }}
          onDragLeave={imageDraft.handleDragLeave}
          onDrop={(event) => {
            if (attachmentsAvailable) imageDraft.handleDrop(event);
            else if (event.dataTransfer.types.includes("Files")) {
              event.preventDefault();
              imageDraft.reportError(attachmentsUnavailableReason ?? "Image attachments are unavailable.");
            }
          }}
          className={`
            ui-control-surface composer-surface relative
            ${layout === "hero" ? "lc-composer-welcome-surface" : ""}
            transition-all duration-200
            ${isFocused ? "composer-surface-focused shadow-lg shadow-black/20" : ""}
            ${imageDraft.isDraggingImages ? "ring-1 ring-white/70" : ""}
          `}
        >
          <input
            key={sessionId}
            ref={imageInputRef}
            type="file"
            disabled={!attachmentsAvailable}
            multiple
            accept={CHAT_IMAGE_MIME_TYPES.join(",")}
            className="sr-only"
            aria-label="Choose images to attach"
            onChange={(event) => {
              const files = event.currentTarget.files;
              if (attachmentsAvailable && files) void imageDraft.addFiles(Array.from(files), "upload");
              event.currentTarget.value = "";
            }}
          />
          {attachmentsAvailable && imageDraft.isDraggingImages ? (
            <ChatImageDropOverlay testId="chat-composer-drop-overlay" />
          ) : null}
          {hasReviewComments ? (
            <div role="group" aria-label="Review comments" className="mb-3 flex flex-wrap gap-2">
              {reviewComments.map((comment) => {
                const isExpanded = expandedReviewCommentId === comment.id;
                const lineSide = "lineSide" in comment ? comment.lineSide : undefined;
                return (
                  <div
                    key={comment.id}
                    className="relative inline-flex items-center gap-1 rounded-full border border-zinc-700 bg-zinc-900/90 pr-1"
                  >
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedReviewCommentId((current) =>
                          current === comment.id ? null : comment.id,
                        )
                      }
                      className="rounded-full px-3 py-1.5 text-xs text-zinc-200 transition-colors hover:bg-zinc-800"
                    >
                      {getReviewCommentDisplayLabel(comment)}
                    </button>
                    {onRemoveReviewComment ? (
                      <button
                        type="button"
                        onClick={() => {
                          onRemoveReviewComment(comment.id);
                          setExpandedReviewCommentId((current) =>
                            current === comment.id ? null : current,
                          );
                        }}
                        className="rounded-full p-1 text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
                        aria-label={`Remove ${getReviewCommentDisplayLabel(comment)} from review request`}
                      >
                        <X size={12} />
                      </button>
                    ) : null}
                    {isExpanded ? (
                      <div className="ui-surface-popover absolute left-0 top-full z-20 mt-2 w-80 max-w-[80vw] p-3 text-left">
                        <div className="text-xs font-semibold text-zinc-100">
                          {comment.filePath}
                        </div>
                        <div className="mt-1 text-[11px] uppercase tracking-[0.16em] text-zinc-500">
                          {lineSide ? `${lineSide} line` : "Line"} {comment.line}
                        </div>
                        {comment.linePreview ? (
                          <div className="mt-2 rounded-md border border-zinc-800 bg-black/40 px-2 py-1 font-mono text-[11px] text-zinc-400">
                            {comment.linePreview}
                          </div>
                        ) : null}
                        <p className="mt-2 text-sm leading-6 text-zinc-200">
                          {comment.note}
                        </p>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : null}

          {draftContext}
          <ChatImageAttachmentStrip
            attachments={imageDraft.attachments}
            onRemove={imageDraft.remove}
          />

          {collapsedSetup && <button type="button" className="flex w-full items-center justify-between gap-2 text-left text-sm"
            onClick={() => {
              setExpandedSetup(sessionId);
              requestAnimationFrame(() => {
                textareaRef.current?.focus();
                textareaRef.current?.setSelectionRange(0, 0);
              });
            }}>
            <span className="min-w-0 truncate">{input.split("\n", 1)[0]?.replace(onboardingSkill.reference, onboardingSkill.pluginTitle + ": " + onboardingSkill.displayName)}</span>
            <span className="shrink-0 text-xs text-zinc-400 hover:text-white">Review request</span>
          </button>}
          <textarea
            hidden={collapsedSetup}
            spellCheck={spellcheck}
            ref={textareaRef}
            readOnly={inputReadOnly}
            value={input}
            onChange={(e) => {
              // A native dialog can restore focus during React cleanup without delivering onFocus.
              setIsFocused(e.currentTarget === document.activeElement);
              setHasSelection(e.currentTarget.selectionStart !== e.currentTarget.selectionEnd);
              setUnconfirmedFollowUp(false);
              const value = e.currentTarget.value;
              // A leading /plan can include a draft. Never escalate to Build from pasted text.
              const prefix = !composing && canSwitchMode && !isPlanMode && /^\/plan[ \t]+/iu.exec(value);
              if (prefix) {
                handleModeChange("plan");
                const position = Math.max(0, e.currentTarget.selectionStart - prefix[0].length);
                const draft = value.slice(prefix[0].length);
                pendingCaret.current = { value: draft, position };
                onChange(draft);
                setCursorPosition(position);
              } else {
                onChange(value);
                setCursorPosition(e.currentTarget.selectionStart);
              }
              setDismissedMentionKey(null);
            }}
            onPaste={(event) => {
              if (attachmentsAvailable) imageDraft.handlePaste(event);
              else if (Array.from(event.clipboardData.files ?? []).some((file) =>
                hasUnknownFileType(file.type) || file.type.startsWith("image/"))) {
                event.preventDefault();
                imageDraft.reportError(attachmentsUnavailableReason ?? "Image attachments are unavailable.");
              }
            }}
            onKeyDown={handleKeyDown}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            onFocus={() => { setIsFocused(true); syncCursorPosition(); }}
            onBlur={() => { setIsFocused(false); setComposing(false); }}
            onClick={syncCursorPosition}
            onKeyUp={syncCursorPosition}
            onSelect={syncCursorPosition}
            aria-describedby={visibleUnavailableReason ? unavailableDescriptionId : undefined}
            aria-autocomplete="list"
            aria-controls={shouldShowFilePicker ? filePickerListId : picker.listId}
            aria-expanded={shouldShowFilePicker || Boolean(picker.listId)}
            aria-activedescendant={activeSuggestionId ?? picker.activeId}
            placeholder={effectivePlaceholder}
            rows={1}
            className={`w-full bg-transparent text-sm text-white placeholder-zinc-500 focus:outline-none resize-none overflow-x-hidden overflow-y-auto min-h-[20px] ${hasInput ? "max-h-[200px]" : "max-h-[400px]"}`}
            style={{ lineHeight: "1.5", fieldSizing: "content" }}
          />
          {!collapsedSetup && !composerPreferences.plainTextComposer && input.trim() ? (
            <details open className="mt-2 border-t border-zinc-800/70 pt-2">
              <summary className="w-fit cursor-pointer select-none text-[11px] text-zinc-500 hover:text-zinc-300">
                Formatted Markdown preview
              </summary>
              <div className="mt-2 max-h-40 overflow-y-auto rounded-md bg-black/20 px-2 py-1.5">
                <ComposerMarkdownPreview content={input} />
              </div>
            </details>
          ) : null}

          {reviewCommentError ? (
            <div className="ui-control-surface mt-3 px-3 py-2 text-xs text-amber-100">
              {reviewCommentError}
            </div>
          ) : null}

          {unconfirmedFollowUp && (hasInput || hasImageAttachments) ? (
            <p role="alert" className="mt-2 text-xs text-amber-200">
              Follow-up delivery unconfirmed. Check the chat and queue before sending again.
            </p>
          ) : sendingFollowUp ? (
            <p role="status" className="mt-2 text-xs text-zinc-400">Sending follow-up…</p>
          ) : isComposerActiveRun && !onFollowUpSubmit && canSubmit && !visibleUnavailableReason && !hasReviewComments ? (
            <p role="status" className="mt-2 text-xs text-zinc-400">Checking saved task status…</p>
          ) : null}
          {imageDraft.isReading && (
            <p role="status" className="mt-2 text-xs text-zinc-400">Preparing images…</p>
          )}
          {imageDraft.error ? (
            <div role="alert" className="mt-2 flex items-center gap-2 text-xs text-amber-200">
              <span className="min-w-0 break-words">{imageDraft.error}</span>
              <button type="button" className="shrink-0 rounded p-1 hover:bg-white/10"
                aria-label="Dismiss attachment notice" onClick={() => imageDraft.reportError(null)}>
                <X size={14} />
              </button>
            </div>
          ) : null}

          {visibleUnavailableReason ? (
            <p id={unavailableDescriptionId} role="status" className="mt-3 text-xs text-zinc-400">
              {visibleUnavailableReason}
            </p>
          ) : null}
          <ComposerSnapshot.Provider value={composerSnapshot}>{providerNotice}</ComposerSnapshot.Provider>
          <ChatComposerToolbar
            addControl={
              <button
                type="button"
                aria-label="Attach images"
                title={attachmentsAvailable ? "Attach images" : attachmentsUnavailableReason ?? "Image attachments unavailable"}
                disabled={!attachmentsAvailable || isHidden || !viewActive || (isComposerActiveRun && !onFollowUpSubmit)}
                onClick={() => imageInputRef.current?.click()}
                className="inline-flex size-8 items-center justify-center rounded-lg text-zinc-300 transition-colors hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Paperclip size={16} aria-hidden="true" />
              </button>
            }
            modelPicker={modelPicker}
            permissionControl={livePermission ?? (
              <ChatComposerPermissionControl
                key={sessionId}
                value={permissionMode}
                availableModes={availablePermissionModes}
                environmentKind={permissionEnvironment}
                onChange={onPermissionModeChange}
                disabled={isComposerActiveRun || isHidden}
              />
            )}
            planControl={isPlanMode ? (
              <button
                type="button"
                disabled={!canSwitchMode}
                aria-describedby={planDescriptionId}
                onClick={() => {
                  handleModeChange("build");
                  textareaRef.current?.focus();
                }}
                title={canSwitchMode ? "Switch to Build (Shift+Tab)" : "Plan mode"}
                aria-label={canSwitchMode ? "Switch to Build" : "Plan mode active"}
                className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs text-zinc-300 transition-colors enabled:hover:bg-zinc-800/70 enabled:hover:text-zinc-100 disabled:cursor-default"
              >
                <ListTodo size={14} aria-hidden="true" />
                Plan
                <span id={planDescriptionId} className="sr-only">Plan mode is read-only. Switch to Build to make changes.</span>
              </button>
            ) : undefined}
            providerQuota={providerQuota}
            actions={
              <>
                {layout === "docked" && showContextWindowUsage ? (
                  <ChatComposerContextControl
                    budget={contextBudget}
                    usage={usage}
                    onCompact={onCompact}
                    onOpenDetails={onContextOpen}
                  />
                ) : null}
                <ComposerSubmitControls
                  isActive={isComposerActiveRun}
                  canResume={submissionAvailable && canResume && !canSubmit}
                  onResume={onResume}
                  canSubmit={canSubmit}
                  sendingFollowUp={sendingFollowUp}
                  canSendMessage={canSendMessage}
                  unavailableReason={hasInput && !showSubmissionUnavailableNotice ? unavailableReason : undefined}
                  canStop={shouldShowStop}
                  followUpAvailable={
                    submissionAvailable && onFollowUpSubmit !== undefined && !hasReviewComments
                  }
                  preferences={composerPreferences}
                  modifierShortcutLabel={modifierShortcutLabel}
                  onSend={() => void submitComposer()}
                  onFollowUp={(delivery) => void submitComposer(delivery)}
                  onStop={onStop}
                />
              </>
            }
          />
        </div>
        {!isHidden && workspaceBar ? <div className="lc-composer-workspace-row min-w-0">{workspaceBar}</div> : null}
      </form>
    </>
  );
}

function ComposerMarkdownPreview({ content }: { content: string }) {
  const preview = useDeferredValue(content);
  return <MarkdownMessageContent content={preview} isUser />;
}

function getSuggestionIcon(path: string, entryType: string) {
  if (entryType === "tree") {
    return Folder;
  }

  if (
    path.endsWith(".tsx") ||
    path.endsWith(".ts") ||
    path.endsWith(".jsx") ||
    path.endsWith(".js")
  ) {
    return FileCode2;
  }

  if (path.endsWith(".md")) {
    return Info;
  }

  if (path.endsWith(".sh")) {
    return TerminalSquare;
  }

  return FileText;
}

function getSuggestionIconClass(path: string, entryType: string): string {
  if (entryType === "tree") {
    return "text-blue-400";
  }

  if (
    path.endsWith(".tsx") ||
    path.endsWith(".ts") ||
    path.endsWith(".jsx") ||
    path.endsWith(".js")
  ) {
    return "text-sky-400";
  }

  if (path.endsWith(".md")) {
    return "text-blue-400";
  }

  if (path.endsWith(".sh")) {
    return "text-orange-400";
  }

  return "text-zinc-300";
}
