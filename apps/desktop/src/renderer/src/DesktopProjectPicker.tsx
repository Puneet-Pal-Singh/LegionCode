import { useViewportPopoverPosition } from "@legioncode/client-ui";
import { Check, Folder, FolderPlus, GitBranch, Search, Settings2 } from "lucide-react";
import { cloneElement, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type KeyboardEvent, type ReactElement } from "react";
import { createPortal } from "react-dom";

export type DesktopProjectChip = ReactElement<ButtonHTMLAttributes<HTMLButtonElement> & { ref?: React.Ref<HTMLButtonElement> }>;

interface DesktopProjectOption {
  id: string;
  label: string;
}

export function DesktopProjectPicker({
  projectName,
  selectedId,
  projects,
  unavailableReason,
  onSelect,
  onAdd,
  onNoProject,
  onManage,
  onWorktrees,
  chip,
}: {
  projectName?: string;
  selectedId?: string;
  projects: readonly DesktopProjectOption[];
  unavailableReason?: string;
  onSelect: (id: string) => void;
  onAdd: (back: () => void) => void;
  onNoProject?: () => void;
  onManage?: () => void;
  onWorktrees?: () => void;
  chip?: DesktopProjectChip;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const showing = open && !unavailableReason;
  const position = useViewportPopoverPosition(showing, trigger, panel, {
    align: "auto",
    gap: 4,
    preferredWidth: 236,
    minWidth: 200,
  });
  const matches = projects.filter(({ label }) =>
    label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );

  useEffect(() => {
    if (unavailableReason) setOpen(false);
  }, [unavailableReason]);

  useEffect(() => {
    if (!showing) return;
    const frame = requestAnimationFrame(() => search.current?.focus());
    const closeOutside = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && !panel.current?.contains(target) && !trigger.current?.contains(target)) {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("focusin", closeOutside);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("focusin", closeOutside);
    };
  }, [showing]);

  function closeAndFocusTrigger() {
    setOpen(false);
    trigger.current?.focus();
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeAndFocusTrigger();
      return;
    }
    if (!["Enter", "ArrowDown", "ArrowUp"].includes(event.key)) return;
    const rows = Array.from(panel.current?.querySelectorAll<HTMLButtonElement>("button") ?? []);
    if (event.key === "Enter" && event.target === search.current) {
      event.preventDefault();
      if (matches.length || !query.trim()) rows[0]?.click();
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const controls = [...(search.current ? [search.current] : []), ...rows];
    const index = controls.findIndex((control) => control === event.target);
    const direction = event.key === "ArrowDown" ? 1 : -1;
    controls[(index + direction + controls.length) % controls.length]?.focus();
  }

  const triggerProps = {
    ref: trigger,
    type: "button" as const,
    "aria-haspopup": "dialog" as const,
    "aria-expanded": showing,
    "aria-controls": showing ? id : undefined,
    disabled: Boolean(unavailableReason || chip?.props.disabled),
    onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
      chip?.props.onClick?.(event);
      setQuery("");
      setOpen(!open);
    },
  };

  return <>
    {chip ? cloneElement(chip, triggerProps) : (
      <button
        {...triggerProps}
        className="desktop-greeting-project"
        aria-label={`Change project from ${projectName}`}
        title={unavailableReason}
      >
        {projectName}
      </button>
    )}
    {showing ? createPortal(
      <div
        ref={panel}
        id={id}
        role="dialog"
        aria-label="Switch project"
        className="desktop-project-popover"
        style={position}
        onKeyDown={navigate}
      >
        <div className="desktop-project-search">
          <Search size={15} strokeWidth={1.75} aria-hidden="true" />
          <input ref={search} type="search" value={query} aria-label="Search projects"
            placeholder="Search projects…" onChange={(event) => setQuery(event.currentTarget.value)} />
        </div>
        <div className="desktop-project-options">
          {matches.map((project) => (
            <button key={project.id} type="button" className="desktop-project-option"
              aria-current={selectedId === project.id ? "true" : undefined}
              onClick={() => { closeAndFocusTrigger(); onSelect(project.id); }}>
              <span className="desktop-project-monogram" aria-hidden="true">{project.label.split(/[-_\s]+/u, 2).map((part) => part[0]).join("").slice(0, 2).toUpperCase()}</span>
              <span className="truncate" title={project.label}>{project.label}</span>
              {selectedId === project.id ? <Check size={15} strokeWidth={1.75} className="ml-auto shrink-0 text-zinc-300" aria-hidden="true" /> : null}
            </button>
          ))}
          {matches.length === 0 ? <p role="status">{query.trim() ? "No matching projects" : "No saved projects"}</p> : null}
        </div>
        {onNoProject ? (
          <div className="desktop-project-choice">
            <button type="button" className="desktop-project-option"
              aria-current={!selectedId ? "true" : undefined}
              onClick={() => { closeAndFocusTrigger(); onNoProject(); }}>
              <Folder size={16} strokeWidth={1.75} className="desktop-project-action-icon" aria-hidden="true" /> No project
              {!selectedId ? <Check size={15} strokeWidth={1.75} className="ml-auto shrink-0 text-zinc-300" aria-hidden="true" /> : null}
            </button>
          </div>
        ) : null}
        <button type="button" className="desktop-project-option desktop-project-add"
          onClick={() => {
            closeAndFocusTrigger();
            onAdd(() => setOpen(true));
          }}>
          <FolderPlus size={16} strokeWidth={1.75} className="desktop-project-action-icon" aria-hidden="true" /> New project
        </button>
        {onWorktrees ? <button type="button" className="desktop-project-option"
          onClick={() => { closeAndFocusTrigger(); onWorktrees(); }}>
          <GitBranch size={16} strokeWidth={1.75} className="desktop-project-action-icon" aria-hidden="true" /> Linked worktrees
        </button> : null}
        {onManage ? <button type="button" className="desktop-project-option"
          onClick={() => { closeAndFocusTrigger(); onManage(); }}>
          <Settings2 size={16} strokeWidth={1.75} className="desktop-project-action-icon" aria-hidden="true" /> Manage projects
        </button> : null}
      </div>,
      document.body,
    ) : null}
  </>;
}
