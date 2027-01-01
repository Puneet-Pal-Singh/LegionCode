import { pickerRow, WorkspacePickerPanel, workspacePickerPosition } from "./WorkspacePickerPanel.js";
import {
  cloneElement,
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ButtonHTMLAttributes,
  type RefAttributes,
} from "react";
import { createPortal } from "react-dom";
import { Check, X, FolderOpen, Plus, Github, Link } from "lucide-react";
import { useOutsideDismiss } from "../hooks/useOutsideDismiss.js";
import { useViewportPopoverPosition } from "../hooks/useViewportPopoverPosition.js";

interface ProjectChooserProps {
  currentProject?: string;
  projects: readonly { id: string; label: string; detail?: string }[];
  onSelect: (project: string) => void;
  onNewProject: () => void;
  onClone?: () => void;
  onOpenFolder?: () => void;
  onGitHub?: () => void;
  onNoProject?: () => void;
  children: ReactElement<ButtonHTMLAttributes<HTMLButtonElement> & RefAttributes<HTMLButtonElement>>;
}

export function ProjectChooser({
  currentProject,
  projects,
  onSelect,
  onNewProject,
  onClone, onOpenFolder, onGitHub, onNoProject,
  children,
}: ProjectChooserProps) {
  const [isOpen, setIsOpen] = useState(false);
  const dialogId = useId();
  const rootRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setIsOpen(false), []);
  const insideRefs = useMemo(() => [panelRef], []);
  const panelStyle = useViewportPopoverPosition(isOpen, triggerRef, panelRef, {
    ...workspacePickerPosition,
    // Leave room for both the project list and the fixed actions below it.
    minSpaceBelow: Infinity,
    preferredWidth: 360,
  });
  // The shared dismissal owner also guards Escape during IME composition and
  // restores the trigger without reclaiming focus after an outside click.
  useOutsideDismiss(rootRef, isOpen, close, {
    additionalRefs: insideRefs,
    escapeFocusRef: triggerRef,
  });
  const choose = (action: () => void) => {
    close();
    if (triggerRef.current?.isConnected && !triggerRef.current.disabled)
      triggerRef.current.focus({ preventScroll: true });
    // Restore before dispatch: a newly opened repository dialog owns its focus.
    action();
  };

  return (
    <span
      ref={rootRef}
      className="relative inline-flex min-w-0 max-w-full"
    >
      {cloneElement(children, {
        ref: triggerRef,
        "aria-haspopup": "dialog",
        "aria-expanded": isOpen,
        "aria-controls": isOpen ? dialogId : undefined,
        onClick: (event) => {
          children.props.onClick?.(event);
          if (event.defaultPrevented || children.props.disabled) return;
          setIsOpen((current) => !current);
        },
      })}
      {isOpen && typeof document !== "undefined" ? createPortal(
        <WorkspacePickerPanel
          panelRef={panelRef} id={dialogId} style={panelStyle} className="lc-composer-picker" title="Choose project"
          searchLabel="Search projects" kind="projects" items={projects} current={currentProject}
          empty={onNoProject ? "No projects yet. Add one to work with a repository." : "No projects yet. Add a local folder to get started."}
          onSelect={id => choose(() => onSelect(id))}
        >
          {([
            [Plus, "New project", onNewProject],
            [Github, "GitHub repository", onGitHub],
            [Link, "Clone from URL", onClone],
            [FolderOpen, "Open from folder", onOpenFolder],
          ] as const).map(([Icon, label, action]) => action && (
            <button key={label} type="button" onClick={() => choose(action)} className={pickerRow}>
              <Icon size={15} className="text-zinc-400" /> {label}
            </button>
          ))}
          {onNoProject && <button type="button" className={pickerRow} onClick={() => choose(onNoProject)} aria-pressed={!currentProject}>
            <X size={15} aria-hidden /> Don’t work in a project
            {!currentProject && <Check size={15} className="ml-auto" aria-label="Selected" />}
          </button>}
        </WorkspacePickerPanel>, document.body,
      ) : null}
    </span>
  );
}
