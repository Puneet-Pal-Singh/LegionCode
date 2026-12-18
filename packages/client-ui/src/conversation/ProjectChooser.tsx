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
import { Check, Folder, X, FolderOpen, Plus, Github, Link, Search } from "lucide-react";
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
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const close = useCallback(() => setIsOpen(false), []);
  const insideRefs = useMemo(() => [panelRef], []);
  const panelStyle = useViewportPopoverPosition(isOpen, triggerRef, panelRef, {
    align: "auto", placement: "above", preferredWidth: 312, minWidth: 252, gap: 5, keepTriggerVisible: true,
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
  const row = "flex min-h-[32px] w-full items-center gap-[9px] rounded-full px-[11px] text-left text-[1rem] text-zinc-200 hover:bg-white/[0.08] focus-visible:bg-white/10 focus-visible:outline-none";
  const visibleProjects = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return projects
      .filter((project) => project.label.toLowerCase().includes(normalizedQuery) || project.detail?.toLowerCase().includes(normalizedQuery))
      .sort((left, right) => Number(right.id === currentProject) - Number(left.id === currentProject));
  }, [projects, query, currentProject]);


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
          className="fixed z-[80] flex flex-col overflow-y-auto rounded-[20px] border border-white/10 bg-[#222]/95 p-[7px] shadow-2xl backdrop-blur-xl"
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
            if (event.key === "Enter" && event.target === searchRef.current && visibleProjects[0]) {
              event.preventDefault();
              buttons[0]?.click();
            } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
              const next = event.key === "ArrowDown" ? index + 1 : index === -1 ? buttons.length - 1 : index - 1;
              (buttons[next] ?? searchRef.current)?.focus();
            }
          }}
          style={panelStyle}
        >
            <label className="mx-[10px] flex h-[36px] shrink-0 items-center gap-[9px] border-b border-white/10 pb-1 text-zinc-400">
              <Search size={16} aria-hidden="true" />
              <input
                ref={searchRef}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                aria-label="Search projects" placeholder="Search projects"
                className="min-w-0 flex-1 bg-transparent text-[1rem] text-zinc-100 outline-none placeholder:text-zinc-400"
              />
            </label>
          <div className="my-1 max-h-[224px] min-h-[34px] overflow-y-auto overscroll-contain">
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
                className={row}
                aria-pressed={project.id === currentProject}
              >
                <Folder size={16} className="shrink-0 text-zinc-400" />
                <span className="min-w-0 flex-1 truncate">
                  {project.label}
                </span>
                {project.detail && (
                  <span className="max-w-[42%] truncate text-zinc-400">{project.detail}</span>
                )}
                {project.id === currentProject ? (
                  <Check size={16} aria-label="Selected" />
                ) : null}
              </button>
            ))}
          </div>
          <div className="shrink-0 before:mx-[10px] before:mb-1 before:block before:border-t before:border-white/10">
            {([
              [Plus, "New project", onNewProject],
              [Github, "GitHub repository", onGitHub],
              [Link, "Clone from URL", onClone],
              [FolderOpen, "Open from folder", onOpenFolder],
            ] as const).map(([Icon, label, action]) => action && (
              <button key={label} type="button" onClick={() => choose(action)} className={row}>
                <Icon size={16} className="text-zinc-400" /> {label}
              </button>
            ))}
            {onNoProject && <button type="button" className={row} onClick={() => choose(onNoProject)} aria-pressed={!currentProject}>
              <X size={16} aria-hidden /> Don’t work in a project
              {!currentProject && <Check size={16} className="ml-auto" aria-label="Selected" />}
            </button>}
          </div>
        </div>, document.body,
      ) : null}
    </span>
  );
}
