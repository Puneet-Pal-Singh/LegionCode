import {
  Check,
  ClipboardCopy,
  Copy,
  Ellipsis,
  BookOpen,
  CodeXml,
  WrapText,
  type LucideIcon,
} from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { useOutsideDismiss } from "../hooks/useOutsideDismiss.js";

interface FileOptionsMenuProps {
  path: string;
  content?: string;
  wordWrap: boolean;
  richPreview?: boolean;
  onWordWrapChange: (enabled: boolean) => void;
  onRichPreviewChange?: (enabled: boolean) => void;
  inlineFileActions?: boolean;
}

interface FileAction {
  label: string;
  icon: LucideIcon;
  onClick: () => void;
  pressed?: boolean;
}

export function FileOptionsMenu({
  path, content, wordWrap, richPreview, onWordWrapChange, onRichPreviewChange, inlineFileActions,
}: FileOptionsMenuProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [copied, setCopied] = useState<string>();
  const menuRef = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setIsOpen(false), []);
  useOutsideDismiss(menuRef, isOpen, close, { escapeFocusRef: trigger });

  async function copy(value: string, indicatePath = false) {
    try {
      await navigator.clipboard.writeText(value);
      if (indicatePath) setCopied(path);
    } catch (error) {
      console.error("[file-options-menu/copy] Failed to copy:", error);
    }
  }

  const options: FileAction[] = [];
  const format = /\.html?$/i.test(path) ? "HTML" : "Markdown";
  if (onRichPreviewChange) options.push({
    label: richPreview ? `Show ${format} source` : `Show ${format} preview`,
    icon: richPreview ? CodeXml : BookOpen, onClick: () => onRichPreviewChange(!richPreview),
  });
  if (content !== undefined) options.push({
    label: "Copy file contents", icon: Copy, onClick: () => void copy(content),
  });
  options.push({ label: "Copy path", icon: copied === path ? Check : ClipboardCopy, onClick: () => void copy(path, true) });
  if (!richPreview) options.push({
    label: wordWrap ? "Disable word wrap" : "Enable word wrap",
    icon: WrapText, pressed: wordWrap, onClick: () => onWordWrapChange(!wordWrap),
  });

  if (inlineFileActions) {
    return (
      <div className="desktop-files-inline-actions">
        {options.map(({ label, icon: Icon, onClick, pressed }) => (
          <button key={label} type="button" className="desktop-sidebar-tab-action"
            aria-label={label} title={label} aria-pressed={pressed} onClick={onClick}>
            <Icon size={16} aria-hidden="true" />
          </button>
        ))}
      </div>
    );
  }

  return (
    <div ref={menuRef} className="relative">
      <button ref={trigger} type="button" onClick={() => setIsOpen((current) => !current)}
        className="rounded-md p-1.5 text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
        aria-label="File options" title="File options" aria-haspopup="menu" aria-expanded={isOpen}>
        <Ellipsis size={16} aria-hidden="true" />
      </button>
      {isOpen ? (
        <div role="menu" className="absolute right-0 top-9 z-50 min-w-48 rounded-lg border border-zinc-800 bg-zinc-950 p-1.5 shadow-2xl">
          {options.map(({ label, icon: Icon, onClick }) => (
            <button key={label} type="button" role="menuitem"
              className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm text-zinc-200 hover:bg-zinc-900"
              onClick={() => { onClick(); close(); trigger.current?.focus(); }}>
              <Icon size={14} aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
