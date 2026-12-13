import { useSkillPicker } from "./SkillPicker.js";
import type { ComposerCommand, ComposerSources } from "./composerCompletions.js";
import { useSummaryComposer } from "../workspace/SummaryContent.js";
import { useRef, useEffect, useLayoutEffect, useId, useMemo, useState, type ReactNode } from "react";
import { ComposerSnapshot, useComposerSnapshot } from "../harness/composerHandoff.js";
import { useDevicePreference } from "../settings/devicePreferences.js";
import { motion } from "framer-motion";
import {
  X,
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
import { ChatComposerPlusMenu, type OpenToolSettings } from "./ChatComposerPlusMenu.js";
import {
  applyFileMention,
  filterFileMentionCandidates,
  findActiveFileMention,
  getPreferredMentionPath,
} from "./fileMentions.js";
import {
  CHAT_IMAGE_MIME_TYPES,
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
const BUILD_PLACEHOLDER =
  "Ask LegionCode anything, @ to add files, / for commands";
const PLAN_PLACEHOLDER =
  "Inspect the codebase and outline a safe plan without executing changes";

export interface ChatInputBarProps extends ComposerSources {
  /** New-chat welcome controls, rendered below the input surface. */
  workspaceBar?: ReactNode;
  /** Host-provided draft context that should be submitted with the message. */
  draftContext?: ReactNode;
  hasDraftContent?: boolean;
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
  providerDialog?: ReactNode;
  showContextWindowUsage?: boolean;
  input: string;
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
  placeholder?: string;
  sessionId: string;
  mode?: RunMode;
  availableModes?: readonly RunMode[];
  onModeChange?: (mode: RunMode) => void;
  repoTree?: Array<{ path: string; type: string; sha?: string }>;
  isLoadingRepoTree?: boolean;
  repoTreeError?: string | null;
  repoTreeNotice?: string | null;
  onFileMentionQueryChange?: (query: string | null) => void;
  onOpenToolSettings?: OpenToolSettings;
  onOpenMcp?: () => void;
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
  const imageDraft = useChatImageAttachmentDraft(!props.isHidden && (props.attachmentsAvailable ?? true));
  return <ChatInputBarView {...props} imageDraft={imageDraft} />;
}

function ChatInputBarView({
  workspaceBar,
  draftContext,
  hasDraftContent = Boolean(draftContext),
  imageDraft,
  composerPreferences = {
    plainTextComposer: true,
    sendShortcut: "enter",
    followUpBehavior: "steer",
  },
  renderModelPicker,
  providerNotice,
  providerQuota,
  providerDialog,
  showContextWindowUsage = true,
  input,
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
  placeholder,
  sessionId,
  mode = DEFAULT_RUN_MODE,
  onModeChange,
  availableModes,
  repoTree = [],
  isLoadingRepoTree = false,
  repoTreeError = null,
  repoTreeNotice = null,
  loadSkills,
  loadMcpTools,
  onAttachMcpTool,
  composerCommands,
  onFileMentionQueryChange,
  retryRepoTree,
  layout = "docked",
  contextBudget = null,
  usage = null,
  onCompact,
  onOpenToolSettings,
  onOpenMcp,
  onContextOpen,
  permissionMode,
  availablePermissionModes,
  permissionEnvironment,
  onPermissionModeChange,
}: Omit<ChatInputBarProps, "imageDraft"> & { imageDraft: ChatImageAttachmentDraftBinding }) {
  const spellcheck = useDevicePreference("spellcheck");
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const pendingCaret = useRef<{ value: string; position: number } | null>(null);
  const [composing, setComposing] = useState(false);
  const [hasSelection, setHasSelection] = useState(false);
  const [isFocused, setIsFocused] = useState(false);
  const followUpRequest = useRef<symbol | null>(null);
  const [sendingFollowUp, setSendingFollowUp] = useState(false);
  useLayoutEffect(() => {
    followUpRequest.current = null;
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
  const submissionAvailable = !submissionUnavailableReason &&
    (attachmentsAvailable || !hasImageAttachments);
  const canSubmit = submissionAvailable && (hasInput || hasReviewComments || hasImageAttachments || hasDraftContent);
  const shouldShowStop = canStop && onStop !== undefined;
  const isComposerActiveRun = isLoading || canStop || shouldShowStop;
  const canSendMessage = canSubmit && !isComposerActiveRun;
  const modifierShortcutLabel =
    typeof navigator !== "undefined" &&
    /Mac|iPhone|iPad/.test(navigator.platform)
      ? "⌘+Enter"
      : "Ctrl+Enter";
  const isPlanMode = mode === "plan";
  const canSwitchToBuild = Boolean(onModeChange) &&
    (!availableModes || availableModes.includes("build"));
  const composerSnapshot = useComposerSnapshot(sessionId, input, viewActive && !isHidden && !isComposerActiveRun, onChange);
  useSummaryComposer(viewActive && !isHidden && (!isComposerActiveRun || onFollowUpSubmit) ? {
    createOutput() {
      const textarea = textareaRef.current;
      if (!textarea) return;
      // Leave any existing draft intact and never submit on the user's behalf.
      if (!input) onChange("Create a file named ");
      textarea.focus();
    },
    addSource: attachmentsAvailable ? () => imageInputRef.current?.click() : undefined,
  } : null);
  const planControlDisabled = !canSwitchToBuild || isComposerActiveRun || isHidden;

  const suggestionEntries = useMemo(
    () =>
      repoTree.map((entry) => ({
        path: entry.path,
        type: entry.type,
      })),
    [repoTree],
  );
  const resolvedCursorPosition =
    cursorPosition > 0 ? cursorPosition : input.length;
  const activeMention = useMemo(
    () => findActiveFileMention(input, resolvedCursorPosition),
    [input, resolvedCursorPosition],
  );
  const activeMentionKey = activeMention
    ? `${activeMention.start}:${activeMention.end}:${activeMention.query}`
    : null;
  const filePickerListId = `chat-input-file-picker-${sessionId}`;
  const suggestedFiles = useMemo(
    () =>
      activeMention
        ? filterFileMentionCandidates(
            suggestionEntries.map((entry) => entry.path),
            activeMention.query,
          )
        : [],
    [activeMention, suggestionEntries],
  );
  const suggestedEntries = useMemo(
    () =>
      suggestedFiles
        .map((path) => suggestionEntries.find((entry) => entry.path === path))
        .filter(
          (entry): entry is { path: string; type: string } =>
            entry !== undefined,
        ),
    [suggestedFiles, suggestionEntries],
  );
  const shouldShowFilePicker =
    activeMention !== null && dismissedMentionKey !== activeMentionKey;
  useEffect(() => { onFileMentionQueryChange?.(!isHidden && shouldShowFilePicker ? activeMention?.query ?? null : null); }, [isHidden, shouldShowFilePicker, activeMention?.query, onFileMentionQueryChange]);
  const canCompactContext =
    Boolean(onCompact) &&
    contextBudget !== null &&
    contextBudget.utilizationPercent >= contextBudget.warningThresholdPercent;
  const shouldShowCompactCommand =
    !composerCommands?.some(c => c.name === "compact") &&
    canCompactContext &&
    !shouldShowFilePicker &&
    input.trimStart().startsWith("/") &&
    "/compact".startsWith(input.trim());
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
  useChatComposerTextareaAutosize(textareaRef, input, hasInput, isHidden);

  useLayoutEffect(() => {
    const field = textareaRef.current;
    const pending = pendingCaret.current;
    pendingCaret.current = null;
    if (field && pending && field.value === pending.value) {
      field.setSelectionRange(pending.position, pending.position);
    }
  });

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

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (composing || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) {
      return;
    }

    if (picker.handle(e)) return;
    if (shouldShowFilePicker) {
      if (e.key === "ArrowDown" && suggestedFiles.length > 0) {
        e.preventDefault();
        setMentionNavigationKey(activeMentionKey);
        setHighlightedFileIndex((current) =>
          current >= suggestedFiles.length - 1 ? 0 : current + 1,
        );
        return;
      }

      if (e.key === "ArrowUp" && suggestedFiles.length > 0) {
        e.preventDefault();
        setMentionNavigationKey(activeMentionKey);
        setHighlightedFileIndex((current) =>
          current <= 0 ? suggestedFiles.length - 1 : current - 1,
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
      if (isComposerActiveRun && (!onFollowUpSubmit || hasReviewComments))
        return;
      e.preventDefault();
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
    if (!submissionAvailable) return;
    if (followUpRequest.current || (delivery && !onFollowUpSubmit)) return;
    if (hasImageAttachments && hasReviewComments) {
      imageDraft.reportError(
        "Remove image attachments before sending selected review comments.",
      );
      return;
    }
    // Hold the send slot through acknowledgement, including image-only
    // submissions where detaching the preview immediately empties the draft.
    const request = delivery ? Symbol() : null;
    if (request) {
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
      if (request && followUpRequest.current === request) {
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

  const commands: ComposerCommand[] = [];
  if (onOpenMcp) commands.push({ name: "mcp", description: "Browse MCP servers and tools", run: onOpenMcp });
  if (onOpenToolSettings) commands.push({
    name: "skills", description: "Manage skills", run: () => onOpenToolSettings("skills"),
  });
  if (onModeChange && !isComposerActiveRun) {
    for (const next of ["plan", "build"] as const) {
      if (next === mode || (availableModes && !availableModes.includes(next))) continue;
      commands.push({
        name: next, description: next === "plan" ? "Switch to Plan mode" : "Switch to Build mode",
        run: () => handleModeChange(next),
      });
    }
  }
  if (composerCommands) commands.push(...composerCommands);
  const defaultHint = loadSkills || onOpenToolSettings ? "Ask anything. @ files, $ skills, / commands"
    : isPlanMode ? PLAN_PLACEHOLDER : BUILD_PLACEHOLDER;
  const effectivePlaceholder = placeholder ?? defaultHint;

  const picker = useSkillPicker(
    { loadSkills, loadMcpTools, onAttachMcpTool, composerCommands: commands },
    sessionId, input, cursorPosition,
    isFocused && viewActive && !isHidden && !shouldShowFilePicker && !composing && !hasSelection,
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
      suggestionEntries.map((entry) => entry.path),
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

  const insertMentionTrigger = () => {
    const textarea = textareaRef.current;
    const selectionStart = textarea?.selectionStart ?? input.length;
    const selectionEnd = textarea?.selectionEnd ?? selectionStart;
    const previousCharacter = input[selectionStart - 1];
    const mentionTrigger =
      previousCharacter && !/\s/.test(previousCharacter) ? " @" : "@";
    const nextValue =
      input.slice(0, selectionStart) +
      mentionTrigger +
      input.slice(selectionEnd);

    onChange(nextValue);
    setDismissedMentionKey(null);
    setMentionNavigationKey(null);
    const nextCaret = selectionStart + mentionTrigger.length;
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
            : "relative w-full lc-chat-width mx-auto px-4 pb-3"
        }
      >
        {picker.popup}
        {shouldShowFilePicker ? (
          <div className="ui-surface-popover absolute inset-x-5 bottom-full z-30 mb-2 overflow-hidden">
            <div
              id={filePickerListId}
              role="listbox"
              aria-label="Repository files"
              className="max-h-[19rem] overflow-y-auto p-2"
            >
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
                      onMouseDown={(event) => {
                        event.preventDefault();
                        selectSuggestedFile(entry.path);
                      }}
                      className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left transition-colors ${
                        index === highlightedSuggestionIndex
                          ? "bg-[#2b2b2d] text-white"
                          : "text-zinc-300 hover:bg-white/[0.04]"
                      }`}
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
                      <div className="min-w-0 flex items-baseline gap-1 overflow-hidden">
                        <span className="truncate text-[13px] font-medium text-zinc-100">
                          {entry.path}
                        </span>
                        {directory ? (
                          <span className="truncate text-[11px] text-zinc-600">
                            {directory}
                          </span>
                        ) : null}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        ) : null}
        {shouldShowCompactCommand ? (
          <div className="ui-surface-popover absolute inset-x-5 bottom-full z-30 mb-2 p-2">
            <button
              type="button"
              onMouseDown={(event) => {
                event.preventDefault();
                onChange("/compact");
                requestAnimationFrame(() => textareaRef.current?.focus());
              }}
              className="flex w-full items-center justify-between rounded-md px-3 py-2 text-left text-sm text-zinc-200 transition hover:bg-white/[0.05]"
            >
              <span className="font-medium">/compact</span>
              <span className="text-xs text-zinc-500">
                Summarize older context
              </span>
            </button>
          </div>
        ) : null}

        <div
          data-testid="chat-composer-drop-zone"
          onDragOver={(event) => {
            if (attachmentsAvailable) imageDraft.handleDragOver(event);
            else if (event.dataTransfer.types.includes("Files")) event.preventDefault();
          }}
          onDragLeave={imageDraft.handleDragLeave}
          onDrop={(event) => {
            if (attachmentsAvailable) imageDraft.handleDrop(event);
            else if (event.dataTransfer.types.includes("Files")) event.preventDefault();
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

          <textarea
            spellCheck={spellcheck}
            ref={textareaRef}
            value={input}
            onChange={(e) => {
              onChange(e.target.value);
              setCursorPosition(
                e.target.selectionStart ?? e.target.value.length,
              );
              setDismissedMentionKey(null);
            }}
            onPaste={attachmentsAvailable ? imageDraft.handlePaste : undefined}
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
            style={{ lineHeight: "1.5" }}
          />
          {!composerPreferences.plainTextComposer && input.trim() ? (
            <details open className="mt-2 border-t border-zinc-800/70 pt-2">
              <summary className="w-fit cursor-pointer select-none text-[11px] text-zinc-500 hover:text-zinc-300">
                Formatted Markdown preview
              </summary>
              <div className="mt-2 max-h-40 overflow-y-auto rounded-md bg-black/20 px-2 py-1.5">
                <MarkdownMessageContent content={input} isUser />
              </div>
            </details>
          ) : null}

          {reviewCommentError ? (
            <div className="ui-control-surface mt-3 px-3 py-2 text-xs text-amber-100">
              {reviewCommentError}
            </div>
          ) : null}

          {imageDraft.error ? (
            <div className="ui-control-surface mt-3 px-3 py-2 text-xs text-amber-100">
              {imageDraft.error}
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
              <ChatComposerPlusMenu
                mode={mode}
                availableModes={availableModes}
                attachmentsAvailable={attachmentsAvailable}
                disabled={isComposerActiveRun || isHidden}
                onModeChange={onModeChange ? handleModeChange : undefined}
                onAttachImages={() => { if (attachmentsAvailable) imageInputRef.current?.click(); }}
                onAddRepositoryContext={insertMentionTrigger}
                onOpenToolSettings={onOpenToolSettings}
                onOpenMcp={onOpenMcp}
              />
            }
            modelPicker={renderModelPicker && (
              <ComposerSnapshot.Provider value={composerSnapshot}>
                {renderModelPicker(() => showSwitchWarning(IDLE_SWITCH_WARNING))}
              </ComposerSnapshot.Provider>
            )}
            permissionControl={
              <ChatComposerPermissionControl
                key={sessionId}
                value={permissionMode}
                availableModes={availablePermissionModes}
                environmentKind={permissionEnvironment}
                onChange={onPermissionModeChange}
                disabled={isComposerActiveRun || isHidden}
              />
            }
            planControl={isPlanMode ? (
              <button
                type="button"
                disabled={planControlDisabled}
                aria-describedby={planDescriptionId}
                onClick={() => {
                  handleModeChange("build");
                  textareaRef.current?.focus();
                }}
                title={planControlDisabled ? "Plan mode" : "Plan mode · Switch to Build"}
                aria-label={planControlDisabled ? "Plan mode active" : "Switch to Build"}
                className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs text-zinc-300 transition-colors enabled:hover:bg-zinc-800/70 enabled:hover:text-zinc-100 disabled:cursor-default"
              >
                <ListTodo size={14} aria-hidden="true" />
                Plan
                <span id={planDescriptionId} className="sr-only">Plan mode inspects and outlines steps without running normal mutating execution.</span>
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
        {!isHidden && layout === "hero" && workspaceBar ? <div className="lc-composer-workspace-row min-w-0">{workspaceBar}</div> : null}
      </form>
      {providerDialog}
    </>
  );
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
