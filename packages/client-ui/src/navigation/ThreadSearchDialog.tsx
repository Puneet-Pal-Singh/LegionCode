import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Archive, Folder, FolderPlus, MessageCircle, Settings, SquarePen, type LucideIcon } from "lucide-react";
import { sections, type SettingsSection } from "../settings/settingsCatalog.js";
import type { ThreadSidebarProps } from "./ThreadSidebar.js";

type Props = Pick<ThreadSidebarProps, "projectCheckouts" | "model" | "platform" | "recentWorkspaceSelectionId" |
  "onSelect" | "onCreate" | "onAddWorkspace" | "onOpenSettings"> & {
  onProject?: (id: string) => void;
  dismiss: () => void;
};

type Filter = "All" | "Chats" | "Actions" | "Projects";
interface Result {
  label: string;
  icon: LucideIcon;
  detail?: string;
  unread?: boolean;
  shortcut?: number;
  run: () => void;
}

const settings: SettingsSection[] = [
  "cloud", "computer", "general", "appearance", "chat", "notifications", "shortcuts", "files", "connect", "models",
];

function Highlight({ text, query }: { text: string; query: string }) {
  const index = query ? text.toLocaleLowerCase().indexOf(query) : -1;
  if (index < 0) return text;
  return <>{text.slice(0, index)}<strong className="font-medium text-zinc-50">{text.slice(index, index + query.length)}</strong>{text.slice(index + query.length)}</>;
}

export function ThreadSearchDialog({
  projectCheckouts, model, platform, recentWorkspaceSelectionId, onSelect, onProject, onCreate, onAddWorkspace, onOpenSettings, dismiss,
}: Props) {
  const desktop = platform === "desktop";
  const [filter, setFilter] = useState<Filter>(desktop ? "All" : "Chats");
  const [value, setValue] = useState("");
  const [cursor, setCursor] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  const query = value.trim().toLocaleLowerCase();
  const checkoutDetail = (id: string) => {
    const checkout = projectCheckouts?.get(id);
    return checkout && checkout.repository + " · " + checkout.location;
  };
  const filters: Filter[] = ["All", "Chats"];
  if (onCreate || onAddWorkspace || onOpenSettings) filters.push("Actions");
  if (onProject) filters.push("Projects");

  const threads = useMemo(() => [
    ...model.pinned, ...model.workspaceGroups.flatMap(group => group.threads), ...model.archived,
  ].sort((a, b) => Number(a.isArchived) - Number(b.isArchived) || b.updatedAt.localeCompare(a.updatedAt)), [model]);
  const matches = (label: string) => label.toLocaleLowerCase().includes(query);
  const actions: Result[] = [];
  if (onCreate) actions.push({ label: "New chat", icon: SquarePen, run: () => onCreate() });
  if (onAddWorkspace) actions.push({ label: "Add project", icon: FolderPlus, run: onAddWorkspace });
  if (onOpenSettings) actions.push({ label: "Settings", icon: Settings, run: () => onOpenSettings() });

  const groups: { name: string; start: number; rows: Result[] }[] = [];
  const results: Result[] = [];
  function add(name: string, rows: Result[]) {
    if (!rows.length) return;
    groups.push({ name, rows, start: results.length });
    results.push(...rows);
  }
  if ((filter === "All" || filter === "Actions") && onOpenSettings && (query || filter === "Actions")) {
    add("Settings", settings.filter(key => matches(sections[key].title)).map(key => ({
      label: sections[key].title, icon: sections[key].icon, run: () => onOpenSettings(key),
    })));
  }
  if ((filter === "Projects" || (query && filter === "All")) && onProject) {
    add("Projects", model.workspaceGroups.flatMap(group => {
      const detail = checkoutDetail(group.workspaceSelectionId);
      if (group.workspaceSelectionId === recentWorkspaceSelectionId || !group.label ||
          (!matches(group.label) && !matches(detail ?? ""))) return [];
      return [{ icon: Folder, label: group.label, detail, run: () => onProject(group.workspaceSelectionId) }];
    }));
  }
  if (filter === "Chats" || filter === "All") {
    add("Chats", threads.filter(item => matches(item.title) || matches(item.workspaceLabel ?? "") || matches(checkoutDetail(item.workspaceSelectionId) ?? "")).map((item, index) => ({
      icon: item.isArchived ? Archive : MessageCircle,
      label: item.title,
      unread: item.isUnread && !item.isSelected,
      detail: [item.isArchived && "Archived", item.workspaceSelectionId !== recentWorkspaceSelectionId && (checkoutDetail(item.workspaceSelectionId) ?? item.workspaceLabel)].filter(Boolean).join(" · "),
      shortcut: desktop && index < 5 ? index + 1 : undefined,
      run: () => onSelect(item.selectionId),
    })));
  }
  if (filter === "All" || filter === "Actions") add("Actions", actions.filter(action => matches(action.label)));
  const active = Math.min(cursor, results.length - 1);
  const optionId = (index: number) => id + "-" + index;

  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    input.current?.focus();
    return () => node.close();
  }, []);
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [value, filter]);

  function choose(result: Result) {
    dialog.current?.close();
    dismiss();
    result.run();
  }
  function navigate(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || !results.length) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = (active + (event.key === "ArrowDown" ? 1 : -1) + results.length) % results.length;
      setCursor(next);
      document.getElementById(optionId(next))?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(results[active]!);
    } else if (desktop && event.ctrlKey && /^[1-5]$/.test(event.key)) {
      const result = results.find(row => row.shortcut === Number(event.key));
      if (result) { event.preventDefault(); choose(result); }
    }
  }

  const placeholder = filter === "All" ? "Search" : "Search " + filter.toLowerCase();
  return createPortal(
    <dialog ref={dialog} aria-label="Search" onCancel={dismiss}
      onPointerDown={event => {
        if (event.target !== event.currentTarget) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dismiss();
      }}
      className="fixed inset-0 m-auto resize overflow-hidden rounded-[16px] border border-white/15 p-0 text-zinc-300 shadow-2xl backdrop-blur-xl backdrop:bg-black/25"
      style={{
        width: desktop ? 920 : 768, height: desktop ? 604 : 504,
        maxWidth: "calc(100vw - 24px)", maxHeight: "calc(100dvh - 32px)",
        minWidth: "min(340px, 90vw)", minHeight: "min(240px, 75dvh)",
        background: desktop ? "color-mix(in srgb, var(--lc-color-surface) 93%, transparent)" : "color-mix(in srgb, var(--lc-color-background) 88%, transparent)",
      }}>
      <div className="flex h-full flex-col">
        <input ref={input} role="combobox" aria-autocomplete="list" aria-controls={id} aria-expanded
          aria-activedescendant={active >= 0 ? optionId(active) : undefined} autoComplete="off" spellCheck={false}
          aria-label={placeholder} placeholder={placeholder} value={value} onKeyDown={navigate}
          onChange={event => { setValue(event.target.value); setCursor(0); }}
          className="w-full shrink-0 border-b border-white/15 bg-transparent px-[16px] text-base text-zinc-100 outline-none placeholder:text-zinc-400"
          style={{ height: desktop ? 58 : 50 }} />
        <div id={id} ref={list} role="listbox" aria-label="Search results" className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-[5px]">
          {groups.map(group => (
            <div key={group.name} role="group" aria-label={group.name}>
              <div aria-hidden className="flex h-[33px] items-center px-[11px] pt-1 text-[length:var(--lc-text-meta)] text-zinc-400">{group.name}</div>
              {group.rows.map(({ icon: Icon, ...row }, offset) => {
                const index = group.start + offset;
                return (
                  <div role="option" aria-selected={index === active} key={index} id={optionId(index)}
                    onMouseMove={() => setCursor(index)} onMouseDown={event => event.preventDefault()} onClick={() => choose(results[index]!)}
                    className="flex h-[36px] cursor-pointer items-center gap-[10px] rounded-[9px] px-[12px] text-[length:var(--lc-text-body)] aria-selected:bg-white/10 aria-selected:text-white">
                    <span className="grid w-[16px] shrink-0 place-items-center">{row.unread
                      ? <span aria-label="Unread" className="size-[8px] rounded-full bg-sky-500" />
                      : <Icon size={16} aria-hidden />}</span>
                    <span className="min-w-0 flex-1 truncate" title={row.label}><Highlight text={row.label} query={query} /></span>
                    {row.detail && <span className="max-w-[32%] truncate text-[length:var(--lc-text-meta)] text-zinc-400"><Highlight text={row.detail} query={query} /></span>}
                    {row.shortcut && <kbd className="rounded-full bg-white/5 px-2 font-sans text-[length:var(--lc-text-meta)] text-zinc-400">⌃{row.shortcut}</kbd>}
                  </div>
                );
              })}
            </div>
          ))}
          {!results.length && <p role="status" className="px-[12px] py-5 text-zinc-400">
            {filter === "Chats" && model.status === "loading" ? "Loading chats…" :
              filter === "Chats" && model.status === "error" ? model.error || "Could not load chats" : query ? "No matches" : "No results yet"}
          </p>}
        </div>
        <div role="group" aria-label="Search in" className="mx-[5px] flex shrink-0 gap-1 overflow-x-auto border-t border-white/15 py-[4px] pr-3">
          {filters.map(name => (
            <button key={name} type="button" aria-pressed={name === filter}
              onClick={() => { setFilter(name); setCursor(0); input.current?.focus(); }}
              className="h-[32px] shrink-0 rounded-[10px] px-[11px] text-base font-medium text-zinc-400 hover:bg-white/5 aria-pressed:bg-white/10 aria-pressed:text-zinc-100">
              {name}
            </button>
          ))}
        </div>
      </div>
    </dialog>, document.body,
  );
}
