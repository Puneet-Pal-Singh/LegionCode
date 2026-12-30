import { DesktopCheckoutFiles, type HostedCheckout } from "./DesktopCheckoutFiles";
import { createDiffContentReader } from "@repo/shared-types";
import { useCloudReviewSources, useEnvironmentTab, type ChatImageAttachmentDraftBinding } from "@legioncode/client-ui";
import type { BrowserDraftBinding } from "./DesktopBrowserDraft";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DesktopBrowserPanel } from "./DesktopBrowserPanel";
import { useProjectNavigation } from "./DesktopProjectNavigation";
import { DesktopSidebarFrame } from "./DesktopSidebarFrame";
import { useDesktopSidebarTabs } from "./useDesktopSidebarTabs";
import type { TurnDiffPayload } from "@legioncode/sdk";
import type { DesktopHostedReviewTurn } from "./DesktopHostedConversation";
import type { DesktopRightPanelControls } from "./DesktopRightPanel";
import { DesktopReviewPresentation } from "@legioncode/client-ui/review";
import { useDesktopHostedSavedCommit } from "./useDesktopHostedSavedCommit";

export interface DesktopHostedRightPanelProps {
  browserDraft: BrowserDraftBinding;
  browserImageDraft?: ChatImageAttachmentDraftBinding;
  readonly checkout: HostedCheckout | null;
  readonly review: DesktopHostedReviewTurn | null;
  readonly selectedTurn: boolean;
  readonly onLatestTurn: () => void;
  readonly onClose: () => void;
  readonly onShow: () => void;
  readonly onResize?: (width: number) => void;
  readonly visible: boolean;
}
type TurnRead = {
  readonly review: DesktopHostedReviewTurn;
  readonly status: "loading" | "ready" | "error";
  readonly diff: TurnDiffPayload | null;
};

/** Review of the selected Cloud turn's immutable saved changes. */
export function DesktopHostedRightPanel({
  checkout, review, selectedTurn, onLatestTurn, onClose, onShow, onResize, visible, browserDraft, browserImageDraft,
}: DesktopHostedRightPanelProps) {
  const { tabs, activeId, selectTab, closeTab, addTab, openTool, openChanges, openBrowser, renameTab, floatingId, floatBrowser, hideFloatingBrowser } = useDesktopSidebarTabs(onShow, Boolean(review));
  const { environmentGuard } = useProjectNavigation();
  const environment = useEnvironmentTab(openTool, environmentGuard);
  const repositories = useCloudReviewSources(visible && activeId === "changes");
  const openFiles = checkout ? () => openTool({ id: "files", kind: "files", title: "Files" }) : undefined;
  const [changesOpen, setChangesOpen] = useState(true);
  const [selection, setSelection] = useState<{ review: DesktopHostedReviewTurn; path: string } | null>(null);
  const selectedFile = review?.files.find((file) => selection?.review === review && file.path === selection.path)
    ?? null;
  const [revision, setRevision] = useState(0);
  const [searchReview, setSearchReview] = useState<DesktopHostedReviewTurn | null>(null);
  const wantsDiff = Boolean(review?.savedCommit || selectedFile || (review && searchReview === review));
  const [read, setRead] = useState<TurnRead | null>(null);
  const current = useRef({ review, active: visible });
  current.current = { review, active: visible };
  useEffect(() => { if (selectedTurn && review) openChanges(); }, [selectedTurn, review, openChanges]);
  useEffect(() => {
    if (!visible || activeId !== "changes" || !review || review.error || !wantsDiff) return;
    let reading = true;
    const isCurrent = () => reading && current.current.active && current.current.review === review;
    setRead({ review, status: "loading", diff: null });
    void review.readDiff().then(({ diff }) => {
      if (!isCurrent()) return;
      if (!diff || diff.turnId !== review.turnId) throw new Error("The selected reply has no matching saved diff.");
      setRead({ review, status: "ready", diff });
    }).catch(() => {
      if (isCurrent()) setRead({ review, status: "error", diff: null });
    });
    return () => { reading = false; };
  }, [visible, activeId, review, revision, wantsDiff]);

  const result = read?.review === review ? read : null;
  const turnDiff = result?.diff ?? null;
  const savedCommit = useDesktopHostedSavedCommit(review?.savedCommit, visible && activeId === "changes" ? turnDiff : null);
  const selectedPath = selectedFile?.path ?? null;
  const readPatch = useMemo(() => {
    if (!turnDiff) return null;
    let read: ReturnType<typeof createDiffContentReader> | undefined;
    return (path: string) => (read ??= createDiffContentReader(turnDiff.patch))(path);
  }, [turnDiff]);
  const diff = readPatch && selectedPath ? readPatch(selectedPath) : null;
  const getSearchPatches = useCallback((paths: readonly string[]) => readPatch
    ? paths.flatMap((path) => {
      const patch = readPatch(path);
      return patch ? [{ path, diff: patch }] : [];
    }) : [], [readPatch]);
  const readError = result?.status === "error";

  const message = !review ? "Select a settled reply to review its saved changes."
    : review.error ?? (review.files.length === 0 ? repositories?.emptyLabel ?? "No saved changes in this reply." : undefined);
  const selectPath = (path: string | null) => {
    if (path === null) { setSelection(null); return; }
    const source = current.current;
    if (!source.active || !source.review?.files.some((file) => file.path === path)) return;
    setSelection({ review: source.review, path });
  };
  const controls: DesktopRightPanelControls = {
    isReviewVisible: visible && activeId === "changes",
    reviewDraft: review ? browserDraft : undefined,
    selectedPath: selectedFile?.path ?? null,
    onSelectFile: selectPath,
    isChangesOpen: changesOpen,
    onToggleChanges: () => setChangesOpen((open) => !open),
    isFilesOpen: changesOpen,
    onToggleFiles: () => setChangesOpen((open) => !open),
  };
  const content = (
    <div className="relative flex h-full min-h-0 flex-col overflow-hidden">
    {savedCommit}
    <DesktopReviewPresentation
      key={review?.turnId}
      controls={controls}
      scopeControls={{
        repositories,
        value: selectedTurn ? "turn-diff" : "latest-turn",
        availableScopes: selectedTurn ? ["latest-turn", "turn-diff"] : ["latest-turn"],
        onChange: (scope) => { if (scope === "latest-turn") onLatestTurn(); },
      }}
      canonicalTurn={review !== null}
      files={review?.files ?? []}
      selectedFile={selectedFile}
      onSelectFile={(file) => selectPath(file?.path ?? null)}
      diff={diff}
      getSearchPatches={getSearchPatches}
      onSearchOpen={() => setSearchReview(review)}
      searchLoading={wantsDiff && (!result || result.status === "loading")}
      message={message}
      error={Boolean(review?.error || readError)}
      onRetry={readError ? () => setRevision((value) => value + 1) : undefined}
      missingDiffLabel={!result || result.status === "loading" ? "Loading saved file diff…"
        : "The saved file diff could not be loaded."}
      emptyLabel="No saved changes in this reply."
    />
    </div>
  );
  return (
    <DesktopSidebarFrame tabs={tabs} activeId={activeId}
      onSelectTab={selectTab} onCloseTab={id => environment.close(id, closeTab)} onAddTab={addTab}
      onResize={onResize} onClose={onClose} onShow={onShow} visible={visible}
      onOpenBrowser={openBrowser} actions={{ browser: openBrowser, files: openFiles, changes: openChanges }}>
      {(tab, active) => tab.kind === "files"
        ? checkout ? <DesktopCheckoutFiles key={JSON.stringify(checkout.scope)} {...checkout} />
          : <p role="status" className="p-4 text-sm text-zinc-400">Open a Cloud task to browse its files.</p>
        : tab.kind === "environment" ? environment.content : tab.kind === "browser"
        ? <DesktopBrowserPanel id={tab.id} initialUrl={tab.initialUrl}
          active={active && visible} floating={floatingId === tab.id}
          onFloat={() => { floatBrowser(tab.id); onClose(); }}
          onDock={() => { selectTab(tab.id); onShow(); }}
          onHideFloating={hideFloatingBrowser}
          onTitle={renameTab} browserDraft={browserDraft} browserImageDraft={browserImageDraft} />
        : content}

    </DesktopSidebarFrame>
  );
}
