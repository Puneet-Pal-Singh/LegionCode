import {
  cloneElement,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ButtonHTMLAttributes,
  type RefAttributes,
} from "react";
import { createPortal } from "react-dom";
import { Check, Folder, Box, FolderOpen, FolderPlus, Github, Link, Search } from "lucide-react";
import { useOutsideDismiss } from "../hooks/useOutsideDismiss.js";
import { useViewportPopoverPosition } from "../hooks/useViewportPopoverPosition.js";

interface ProjectChooserProps {
  currentProject?: string;
  projects: readonly { id: string; label: string }[];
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
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const close = useCallback(() => setIsOpen(false), []);
  const insideRefs = useMemo(() => [panelRef], []);
  const panelStyle = useViewportPopoverPosition(isOpen, triggerRef, panelRef, {
    align: "auto", placement: "auto", preferredWidth: 288,
  });
  // The shared dismissal owner also guards Escape during IME composition and
  // restores the trigger without reclaiming focus after an outside click.
  useOutsideDismiss(rootRef, isOpen, close, {
    additionalRefs: insideRefs,
    escapeFocusRef: triggerRef,
  });
  useEffect(() => {
    if (!isOpen || panelStyle.visibility !== "visible") return;
    const firstControl = searchRef.current ??
      panelRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)");
    (firstControl ?? panelRef.current)?.focus({ preventScroll: true });
  }, [isOpen, panelStyle.visibility]);
  const visibleProjects = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return projects
      .filter((project) => project.label.toLowerCase().includes(normalizedQuery))
      .sort((left, right) => left.label.localeCompare(right.label));
  }, [projects, query]);


  const choose = (action: () => void) => {
    setQuery("");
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
          setQuery("");
          setIsOpen((current) => !current);
        },
      })}
      {isOpen && typeof document !== "undefined" ? createPortal(
        <div
          ref={panelRef}
          id={dialogId}
          role="dialog"
          aria-label="Choose project"
          tabIndex={-1}
          className="ui-surface-popover fixed z-50 overflow-y-auto p-2"
          style={panelStyle}
        >
            <label className="flex h-10 items-center gap-2 border-b border-zinc-800 px-2 text-zinc-400">
              <Search size={16} aria-hidden="true" />
              <input
                ref={searchRef}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search projects"
                className="min-w-0 flex-1 bg-transparent text-sm text-zinc-100 outline-none placeholder:text-zinc-500"
              />
            </label>
          <div className="max-h-64 overflow-y-auto py-1">
            {onNoProject && !query.trim() && <button type="button" onClick={() => choose(onNoProject)}
              className="ui-popover-item gap-2" aria-pressed={!currentProject}>
              <Box size={16} /> No project
              <span className="ml-auto text-xs text-zinc-400">Session</span>
              {!currentProject && <Check size={16} />}
            </button>}
            {visibleProjects.length === 0 ? (
              <p className="px-2 py-3 text-xs text-zinc-400">
                {projects.length === 0
                  ? onNoProject ? "No projects yet. Add one to work with a repository." : "No projects yet. Add a local folder to get started."
                  : "No matching projects"}
              </p>
            ) : null}
            {visibleProjects.map((project) => (
              <button
                key={project.id}
                type="button"
                onClick={() => choose(() => onSelect(project.id))}
                className="flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-zinc-200 hover:bg-zinc-800/70"
              >
                <Folder size={16} className="shrink-0 text-zinc-400" />
                <span className="min-w-0 flex-1 truncate">
                  {project.label}
                </span>
                {project.id === currentProject ? (
                  <Check size={16} aria-label="Selected" />
                ) : null}
              </button>
            ))}
          </div>
          <div className="border-t border-zinc-800 pt-1">
            {([
              [FolderPlus, "Create new project", onNewProject],
              [Github, "GitHub repository", onGitHub],
              [Link, "Clone from URL", onClone],
              [FolderOpen, "Open from folder", onOpenFolder],
            ] as const).map(([Icon, label, action]) => action && (
              <button key={label} type="button" onClick={() => choose(action)} className="ui-popover-item gap-2">
                <Icon size={16} className="text-zinc-400" /> {label}
              </button>
            ))}
          </div>
        </div>, document.body,
      ) : null}
    </span>
  );
}
