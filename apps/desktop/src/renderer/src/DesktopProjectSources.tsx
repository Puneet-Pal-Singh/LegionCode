import { PickerModal, WorkspaceDialogFrame } from "@legioncode/client-ui";
import { ArrowLeft, FolderGit2, FolderPlus, Github, Link, Search } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { WorkspaceCloneUrlSchema, WorkspaceProjectNameSchema } from "../../shared/desktop-api";

export function DesktopProjectSources({
  onClose,
  onBack,
  onNewProject,
  onOpenFolder,
  onCloneUrl,
  onOpenGitHub,
}: {
  onClose: () => void;
  onBack?: () => void;
  onNewProject?: (name: string) => void;
  onOpenFolder?: () => void;
  onCloneUrl?: (url: string) => void;
  onOpenGitHub?: () => void;
}) {
  const titleId = useId();
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [query, setQuery] = useState("");
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [page, setPage] = useState<"sources" | "git-url" | "new-project">("sources");
  const isSources = page === "sources";
  const isGitUrl = page === "git-url";
  const fieldValue = isSources ? query : isGitUrl ? url : name;
  const fieldLabel = isSources ? "Search project sources" : isGitUrl ? "Git clone URL" : "Project name";
  const placeholder = isSources ? "Search sources…" : isGitUrl ? "Enter Git clone URL" : "Enter project name";
  const title = isSources ? "New project" : isGitUrl ? "Clone a Git repository" : "Create a Git project";
  const parsedValue = (isGitUrl ? WorkspaceCloneUrlSchema : WorkspaceProjectNameSchema).safeParse(fieldValue);
  const back = isSources ? onBack : () => setPage("sources");

  const previousPage = useRef(page);
  useLayoutEffect(() => {
    if (previousPage.current === page) return;
    previousPage.current = page;
    field.current?.focus({ preventScroll: true });
  }, [page]);

  const selectAndClose = (select: () => void) => () => {
    onClose();
    select();
  };

  const sources = [
    ...(onNewProject ? [
      { label: "New project", description: "Initialize a Git repository in a new folder", Icon: FolderGit2, select: () => setPage("new-project") },
    ] : []),
    ...(onOpenFolder ? [
      { label: "Local folder", description: "Browse for a folder on this computer", Icon: FolderPlus, select: selectAndClose(onOpenFolder) },
    ] : []),
    ...(onCloneUrl ? [
      { label: "Git URL", description: "Clone from a public HTTPS repository", Icon: Link, select: () => setPage("git-url") },
    ] : []),
    ...(onOpenGitHub ? [{ label: "Cloud workspace", description: "Switch to Cloud to choose a GitHub repository", Icon: Github, select: selectAndClose(onOpenGitHub) }] : []),
  ];
  const term = query.trim().toLocaleLowerCase();
  const matches = sources.filter(({ label, description }) =>
    `${label} ${description}`.toLocaleLowerCase().includes(term),
  );

  function continueSetup() {
    const next = isGitUrl ? onCloneUrl : onNewProject;
    if (isSources || !parsedValue.success || !next) return;
    onClose();
    next(parsedValue.data);
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Backspace" && event.target === field.current && !fieldValue && back) {
      event.preventDefault();
      back();
      return;
    }
    if (!isSources || !["ArrowUp", "ArrowDown", "Enter"].includes(event.key)) return;
    const buttons = Array.from(list.current?.querySelectorAll<HTMLButtonElement>("button") ?? []);
    if (event.key === "Enter") {
      if (event.target === field.current) {
        event.preventDefault();
        buttons[0]?.click();
      }
      return;
    }
    if (buttons.length === 0) return;
    event.preventDefault();
    const current = buttons.findIndex((button) => button === event.target);
    const next = event.key === "ArrowDown"
      ? (current + 1) % buttons.length
      : (current < 0 ? buttons.length - 1 : (current - 1 + buttons.length) % buttons.length);
    buttons[next]?.focus();
  }

  return (
    <PickerModal layer="dialog">
      <WorkspaceDialogFrame labelledBy={titleId} onClose={onClose}
        closeLabel={`Close ${title}`}
        className={isSources ? "desktop-project-sources desktop-project-sources-list" : "desktop-project-sources"}
        initialFocusRef={field}>
        <div className="flex min-h-0 flex-col" onKeyDown={navigate}>
          <h2 id={titleId} className="sr-only">{title}</h2>
          <form className="desktop-source-search"
            onSubmit={(event) => { event.preventDefault(); continueSetup(); }}>
            {back ? <button type="button" aria-label={isSources ? "Back to projects" : "Back to sources"}
              onClick={back} className="desktop-source-back"><ArrowLeft size={16} strokeWidth={1.75} aria-hidden="true" /></button> : isSources ? <Search size={16} className="text-zinc-400" aria-hidden="true" /> : null}
            <input key={page} ref={field} type={isSources ? "search" : isGitUrl ? "url" : "text"}
              inputMode={isGitUrl ? "url" : undefined} aria-label={fieldLabel} placeholder={placeholder}
              autoComplete="off" spellCheck={false} value={fieldValue}
              onChange={(event) => {
                const value = event.currentTarget.value;
                if (isSources) setQuery(value);
                else if (isGitUrl) setUrl(value);
                else setName(value);
              }} />
            {!isSources ? <button type="submit" className="desktop-source-continue" disabled={!parsedValue.success}>
              Continue <kbd>Enter</kbd>
            </button> : null}
          </form>
          {!isSources ? (
            <p role="status" className="desktop-source-instructions">
              {fieldValue.trim() && !parsedValue.success
                ? isGitUrl ? "Use an HTTPS repository URL without credentials or parameters." : "Choose a name that can be used for a folder."
                : isGitUrl ? "Enter a public Git URL, then choose where to clone the repository."
                  : "Name the project, then choose where to create its repository."}
            </p>
          ) : (
            <div className="min-h-0 overflow-y-auto px-2 pb-2">
              <div className="desktop-source-section-label">Where does this project live?</div>
              <ul ref={list} aria-label="Project sources" className="desktop-source-results space-y-0.5">
                {matches.map(({ label, description, Icon, select }) => (
                  <li key={label}>
                    <button type="button" className="desktop-project-option desktop-source-option"
                      onClick={select}>
                      <Icon size={16} strokeWidth={1.75} className="desktop-source-icon" aria-hidden="true" />
                      <span className="desktop-source-label">{label}</span>
                      <span className="desktop-source-description">{description}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {matches.length === 0 ? <p role="status" className="px-3 py-4 text-sm text-zinc-400">No matching sources</p> : null}
            </div>
          )}
          {isSources ? (
            <footer className="desktop-source-shortcuts">
              <span><kbd>Enter</kbd> Open</span>
              <span><kbd>Esc</kbd> Close</span>
            </footer>
          ) : null}
        </div>
      </WorkspaceDialogFrame>
    </PickerModal>
  );
}
