import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import type { RunMode } from "@repo/shared-types";
import { motion } from "framer-motion";
import { BookOpenText, Check, ChevronRight, FileCode2, ImagePlus, ListTodo, Paperclip, PlugZap } from "lucide-react";
import { useViewportPopoverPosition } from "../hooks/useViewportPopoverPosition.js";

const toolLinks = [
  { section: "mcp", label: "MCP servers", icon: PlugZap },
  { section: "skills", label: "Skills", icon: BookOpenText },
] as const;

export type OpenToolSettings = (section: (typeof toolLinks)[number]["section"]) => void;

interface ChatComposerPlusMenuProps {
  mode: RunMode;
  availableModes?: readonly RunMode[];
  disabled?: boolean;
  attachmentsAvailable?: boolean;
  onAttachImages: () => void;
  onAddRepositoryContext: () => void;
  onOpenToolSettings?: OpenToolSettings;
  onOpenMcp?: () => void;
  onModeChange?: (mode: RunMode) => void;
}

export function ChatComposerPlusMenu({
  mode,
  availableModes,
  disabled = false,
  attachmentsAvailable = true,
  onAttachImages,
  onAddRepositoryContext,
  onOpenToolSettings,
  onOpenMcp,
  onModeChange,
}: ChatComposerPlusMenuProps) {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const isMenuOpen = isOpen && !disabled;
  useEffect(() => {
    if (disabled) setIsOpen(false);
  }, [disabled]);
  const menuStyle = useViewportPopoverPosition(
    isMenuOpen,
    containerRef,
    menuRef,
    {
      align: "start",
      placement: "above",
    },
  );

  useEffect(() => {
    if (!isMenuOpen) {
      return;
    }

    const handleOutsideClick = (event: MouseEvent): void => {
      const target = event.target;
      if (!(target instanceof Node)) {
        return;
      }
      if (
        !containerRef.current?.contains(target) &&
        !menuRef.current?.contains(target)
      ) {
        setIsOpen(false);
      }
    };

    const handleEscape = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        setIsOpen(false);
        triggerRef.current?.focus();
      }
    };

    window.addEventListener("mousedown", handleOutsideClick);
    window.addEventListener("keydown", handleEscape);
    return () => {
      window.removeEventListener("mousedown", handleOutsideClick);
      window.removeEventListener("keydown", handleEscape);
    };
  }, [isMenuOpen]);

  useEffect(() => {
    if (isMenuOpen && menuStyle.visibility === "visible")
      menuRef.current
        ?.querySelector<HTMLButtonElement>("button:not([disabled])")
        ?.focus();
  }, [isMenuOpen, menuStyle.visibility]);

  const handleMenuKeyDown = (
    event: ReactKeyboardEvent<HTMLDivElement>,
  ): void => {
    const buttons = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>(
        "button:not([disabled])",
      ) ?? [],
    );
    if (buttons.length === 0) return;
    const index = buttons.findIndex(
      (button) => button === document.activeElement,
    );
    if (event.key === "Tab") {
      if (
        (event.shiftKey && index === 0) ||
        (!event.shiftKey && index === buttons.length - 1)
      ) {
        setIsOpen(false);
        triggerRef.current?.focus();
        if (event.shiftKey) event.preventDefault();
      }
      return;
    }
    const next =
      event.key === "ArrowDown"
        ? (index + 1) % buttons.length
        : event.key === "ArrowUp"
          ? index <= 0
            ? buttons.length - 1
            : index - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? buttons.length - 1
              : null;
    if (next !== null) {
      event.preventDefault();
      buttons[next]?.focus();
    }
  };

  const isPlanMode = mode === "plan";
  const canToggleMode =
    !disabled &&
    Boolean(onModeChange) &&
    (!availableModes || availableModes.includes(isPlanMode ? "build" : "plan"));

  return (
    <div className="relative" ref={containerRef}>
      <motion.button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={() => setIsOpen((current) => !current)}
        whileHover={{ scale: disabled ? 1 : 1.1 }}
        whileTap={{ scale: disabled ? 1 : 0.9 }}
        className="inline-flex size-8 items-center justify-center rounded-lg text-zinc-300 transition-colors hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:opacity-60"
        title={onOpenToolSettings || onOpenMcp ? "Attachments, agent tools and mode" : "Attachments and mode"}
        aria-label="Open composer options"
        aria-expanded={isMenuOpen}
        aria-haspopup="menu"
      >
        <Paperclip size={16} aria-hidden="true" />
      </motion.button>

      {isMenuOpen && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={menuRef}
              role="menu"
              className="ui-surface-popover fixed z-50 w-64 overflow-y-auto p-2"
              style={menuStyle}
              onKeyDown={handleMenuKeyDown}
            >
              <button
                type="button"
                role="menuitem"
                disabled={disabled || !attachmentsAvailable}
                title={
                  attachmentsAvailable
                    ? undefined
                    : "Image attachments are unavailable in this environment"
                }
                onClick={() => {
                  if (disabled || !attachmentsAvailable) {
                    return;
                  }
                  onAttachImages();
                  setIsOpen(false);
                }}
                className="ui-popover-item gap-3 disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-transparent disabled:hover:text-zinc-200"
              >
                <ImagePlus size={16} className="text-zinc-400" />
                Attach images
              </button>

              <button
                type="button"
                role="menuitem"
                disabled={disabled}
                onClick={() => {
                  if (disabled) return;
                  onAddRepositoryContext();
                  setIsOpen(false);
                }}
                className="ui-popover-item gap-3 disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-transparent disabled:hover:text-zinc-200"
              >
                <FileCode2 size={16} className="text-zinc-400" />
                Add repository context
              </button>

              {onOpenMcp && (
                <button type="button" role="menuitem" aria-haspopup="dialog" className="ui-popover-item gap-3"
                  onClick={() => {
                    setIsOpen(false);
                    triggerRef.current?.focus();
                    onOpenMcp();
                  }}>
                  <PlugZap size={16} aria-hidden className="text-zinc-400" />
                  <span className="flex-1">Add MCP tools</span>
                  <ChevronRight size={14} aria-hidden className="text-zinc-500" />
                </button>
              )}
              {onOpenToolSettings && <>
                <div role="separator" className="my-1.5 h-px bg-zinc-800" />
                {toolLinks.filter(item => item.section !== "mcp" || !onOpenMcp).map(({ section, label, icon: Icon }) => (
                  <button
                    key={section}
                    type="button"
                    role="menuitem"
                    aria-haspopup="dialog"
                    className="ui-popover-item gap-3"
                    onClick={() => {
                      setIsOpen(false);
                      triggerRef.current?.focus();
                      onOpenToolSettings(section);
                    }}
                  >
                    <Icon size={16} aria-hidden="true" className="text-zinc-400" />
                    <span className="flex-1">{label}</span>
                    <ChevronRight size={14} aria-hidden="true" className="text-zinc-500" />
                  </button>
                ))}
              </>}

              <div role="separator" className="my-1.5 h-px bg-zinc-800" />

              <button
                type="button"
                role="switch"
                aria-checked={isPlanMode}
                aria-label="Toggle plan mode"
                disabled={!canToggleMode}
                onClick={() => {
                  if (!canToggleMode) return;
                  onModeChange?.(isPlanMode ? "build" : "plan");
                  setIsOpen(false);
                  triggerRef.current?.focus();
                }}
                className="ui-popover-item gap-3 disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-transparent disabled:hover:text-zinc-200"
              >
                <ListTodo size={16} aria-hidden="true" className="text-zinc-400" />
                <span className="flex-1">Plan mode</span>
                {isPlanMode ? <Check size={15} aria-hidden="true" className="text-zinc-400" /> : null}
              </button>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
