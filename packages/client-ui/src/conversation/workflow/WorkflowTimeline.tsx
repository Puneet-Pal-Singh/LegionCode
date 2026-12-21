import type { ActiveWorkflowTraceProjection } from "@legioncode/sdk";
import { WorkflowRequestRow } from "./WorkflowRequestRow.js";
import { WebSearchSources } from "./WebSearchSources.js";
import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import {
  BookOpen,
  Check,
  FilePenLine,
  GitBranch,
  Globe,
  Images,
  Monitor,
  Search,
  Square,
  SquareTerminal,
  ListCollapse,
  Wrench,
  ChevronDown,
  ChevronRight,
  Hand,
  ListChecks,
  type LucideIcon,
} from "lucide-react";
import {
  buildActiveWorkflowTrace,
  buildDiffContentFromTurnDiff,
  buildSegmentTitle,
  type ToolActivitySegment,
  type WorkflowItem,
} from "@legioncode/sdk";
import { cn } from "../../classnames.js";
import { MarkdownMessageContent } from "../chat-message/MessageContent.js";
import { itemDisplayText } from "./workflowPresentation.js";
import type { TurnDiffPayload } from "@legioncode/sdk";
import type { ArtifactOpenHandler } from "../artifactOpen.js";
import { parseReadFileOutput } from "@legioncode/sdk";
import { DiffViewer } from "../../review/DiffViewer.js";

// Parent tool rows and nested calls share one compact cadence so opening a
// group does not add a larger gap before its first child.
const WORKFLOW_PARENT_CADENCE = "min-h-7 py-1 text-[length:var(--lc-text-body)] font-normal leading-[1.5]";
const WORKFLOW_CHILD_CADENCE = "min-h-7 py-1 text-[length:var(--lc-text-body)] font-normal leading-[1.5]";

interface WorkflowTimelineProps {
  segments: readonly ToolActivitySegment[];
  turnDiff: TurnDiffPayload | null;
  showThinkingState: boolean;
  onArtifactOpen?: ArtifactOpenHandler;
}

export const WorkflowTimeline = memo(function WorkflowTimeline({
  segments,
  turnDiff,
  showThinkingState,
  onArtifactOpen,
}: WorkflowTimelineProps) {
  const activeTrace = showThinkingState
    ? buildActiveWorkflowTrace(segments)
    : null;
  const consumed = activeTrace?.consumedSegmentKeys.length
    ? new Set(activeTrace.consumedSegmentKeys)
    : null;
  return (
    <div className="space-y-4" data-testid="workflow-tool-viewport">
      {segments.map((segment) =>
        consumed?.has(segment.key) ? null : (
          <WorkflowSegment
            key={segment.key}
            segment={segment}
            turnDiff={turnDiff}
            onArtifactOpen={onArtifactOpen}
          />
        ),
      )}
      {showThinkingState ? (
        <ActiveWorkflowTrace
          key="active-workflow-trace"
          title={activeTrace?.title ?? "Thinking"}
          state={activeTrace?.state ?? "thinking"}
          children={activeTrace?.children ?? []}
          turnDiff={turnDiff}
          onArtifactOpen={onArtifactOpen}
        />
      ) : null}
    </div>
  );
});

function ActiveWorkflowTrace({
  title,
  state,
  children,
  turnDiff,
  onArtifactOpen,
}: {
  title: string;
  state: ActiveWorkflowTraceProjection["state"];
  children: readonly WorkflowItem[];
  turnDiff: TurnDiffPayload | null;
  onArtifactOpen?: ArtifactOpenHandler;
}) {
  const running = children.find(item => item.status === "active" &&
    (item.kind === "tool_call" || item.kind === "command_execution" || item.kind === "file_change"));
  if (state === "thinking" && !children.length) {
    return <div role="status" className={WORKFLOW_PARENT_CADENCE}>
      <span data-testid="active-workflow-title" className="turn-lifecycle-shimmer">{title}</span>
    </div>;
  }
  return (
    <ActivityDisclosure
      title={title}
      active={state === "thinking" || state === "tool"}
      icon={
        state === "thinking"
          ? null
          : state === "waiting_for_approval"
            ? Hand
            : state === "waiting_for_user_input"
              ? ListChecks
              : toolIcon(running)
      }
      hasChildren={children.length > 0}
      defaultExpanded={false}
      titleTestId="active-workflow-title"
      state={state}
    >
      {() => children.map((item) => (
        <WorkflowItemRow
          key={item.itemId}
          item={item}
          turnDiff={turnDiff}
          nested
          onArtifactOpen={onArtifactOpen}
        />
      ))}
    </ActivityDisclosure>
  );
}

function WorkflowSegment({
  segment,
  turnDiff,
  onArtifactOpen,
}: {
  segment: ToolActivitySegment;
  turnDiff: TurnDiffPayload | null;
  onArtifactOpen?: ArtifactOpenHandler;
}) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(true);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || !followRef.current) return;
    viewport.scrollTop = viewport.scrollHeight;
  }, [segment.children.length]);

  const commentary =
    segment.children.length === 1 && segment.children[0]?.kind === "commentary"
      ? segment.children[0]
      : null;
  const reasoning =
    segment.children.length === 1 && segment.children[0]?.kind === "reasoning"
      ? segment.children[0]
      : null;
  const request =
    segment.children.length === 1 &&
    (segment.children[0]?.kind === "approval_request" ||
      segment.children[0]?.kind === "user_input_request")
      ? segment.children[0]
      : null;

  const item = segment.children[0];
  if (item?.kind === "context_compaction") {
    return (
      <div role="status" className={cn(WORKFLOW_PARENT_CADENCE, "flex items-center gap-2",
        item.status === "failed" ? "text-red-400" : "text-zinc-400")}>
        <ListCollapse size={16} aria-hidden="true" className="shrink-0" />
        <span className="min-w-0 break-words">
          {item.text}
          {item.status === "active" ? <span className="turn-lifecycle-shimmer"> · This can take a few minutes</span> : null}
        </span>
      </div>
    );
  }

  if (request)
    return (
      <WorkflowRequestRow item={request} className={WORKFLOW_PARENT_CADENCE} />
    );

  if (commentary) {
    return (
      <div className="py-1 text-[length:var(--lc-text-body)] leading-7 text-zinc-100">
        <MarkdownMessageContent content={itemDisplayText(commentary) ?? ""} isReply />
      </div>
    );
  }

  if (reasoning) {
    return (
      <div className="py-1 text-[length:var(--lc-text-body)] leading-7 text-zinc-100">
        <div
          className={
            reasoning.status === "active" ? "turn-lifecycle-shimmer" : undefined
          }
        >
          <MarkdownMessageContent content={itemDisplayText(reasoning) ?? ""} />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-1">
      {segment.reasoning && segment.children.length === 0 ? (
        <div className="text-[length:var(--lc-text-body)] leading-7 text-zinc-100">
          <span
            className={segment.isActive ? "turn-lifecycle-shimmer" : undefined}
          >
            {itemDisplayText(segment.reasoning) ?? "Thinking"}
          </span>
        </div>
      ) : null}
      {segment.children.length > 0 ? (
        segment.isActive || segment.reasoning || segment.children.length > 1 ? (
          <ActivityDisclosure
            title={buildSegmentTitle(segment)}
            icon={toolIcon(segment.children.find(item => item.status === "active") ?? segment.children[0])}
            active={segment.isActive}
            hasChildren
            defaultExpanded={false}
          >
            {() => (
              <div
                ref={viewportRef}
                onScroll={(event) => {
                  const viewport = event.currentTarget;
                  followRef.current =
                    viewport.scrollHeight -
                      viewport.scrollTop -
                      viewport.clientHeight <
                    24;
                }}
                className="max-h-[60dvh] overflow-y-auto pr-2"
              >
                {segment.children.map((item) => (
                  <WorkflowItemRow
                    key={item.itemId}
                    item={item}
                    turnDiff={turnDiff}
                    nested
                    onArtifactOpen={onArtifactOpen}
                  />
                ))}
              </div>
            )}
          </ActivityDisclosure>
        ) : (
          <WorkflowItemRow
            item={segment.children[0]!}
            turnDiff={turnDiff}
            onArtifactOpen={onArtifactOpen}
          />
        )
      ) : null}
    </div>
  );
}

function ActivityDisclosure({
  title,
  active,
  hasChildren,
  defaultExpanded = false,
  titleTestId,
  state,
  icon: Icon = Wrench,
  children,
}: {
  title: string;
  active: boolean;
  hasChildren: boolean;
  defaultExpanded?: boolean;
  titleTestId?: string;
  state?: ActiveWorkflowTraceProjection["state"];
  icon?: LucideIcon | null;
  children: () => ReactNode;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);

  return (
    <div>
      <button
        type="button"
        aria-expanded={hasChildren ? expanded : undefined}
        aria-disabled={!hasChildren}
        data-testid="activity-disclosure-row"
        data-state={state}
        onClick={() => {
          if (hasChildren) setExpanded((current) => !current);
        }}
        className={cn(
          "group flex max-w-full items-center gap-2.5 text-left text-zinc-400 transition hover:text-zinc-100",
          WORKFLOW_PARENT_CADENCE,
        )}
      >
        {Icon ? <Icon className="h-4 w-4 shrink-0" aria-hidden="true" /> : null}
        <span
          data-testid={titleTestId}
          className={cn(
            "min-w-0 truncate first-letter:uppercase",
            active && "turn-lifecycle-shimmer",
          )}
          title={title}
          role={state ? "status" : undefined}
        >
          {title}
        </span>
        {hasChildren ? (
          <ChevronRight
            data-testid="activity-disclosure-chevron"
            className={cn(
              "h-3.5 w-3.5 transition-transform",
              expanded && "rotate-90",
            )}
            aria-hidden="true"
          />
        ) : null}
      </button>
      {hasChildren && expanded ? (
        <div className="ml-2 mt-2 min-w-0 border-l border-zinc-800 pl-4">{children()}</div>
      ) : null}
    </div>
  );
}

const WorkflowItemRow = memo(function WorkflowItemRow({
  item,
  turnDiff,
  reasoning = false,
  onArtifactOpen,
  nested = false,
}: {
  item: WorkflowItem;
  turnDiff: TurnDiffPayload | null;
  reasoning?: boolean;
  onArtifactOpen?: ArtifactOpenHandler;
  nested?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const text = itemDisplayText(item);
  if (item.kind === "approval_request" || item.kind === "user_input_request") {
    return (
      <WorkflowRequestRow
        item={item}
        className={nested ? WORKFLOW_CHILD_CADENCE : WORKFLOW_PARENT_CADENCE}
      />
    );
  }
  const isCommentary = item.kind === "commentary";
  const isInspectable =
    !isCommentary &&
    item.kind !== "reasoning" &&
    item.kind !== "assistant_message" &&
    item.kind !== "user_message";
  const label = reasoning
    ? (item.safeSummary ?? "Thinking")
    : resolveItemLabel(item, nested);
  const isWebSearch = item.toolFamily === "web" && item.toolName === "web_search";
  const sourceCount = item.webSearchResults?.length;
  const sourcesLabel = sourceCount === undefined
    ? null
    : `${sourceCount} ${sourceCount === 1 ? "source" : "sources"}`;
  const detailLines = [
    item.detail,
    item.inputSummary,
    item.outputSummary,
    item.text,
  ].filter(
    (value, index, values): value is string =>
      Boolean(value?.trim()) &&
      value !== label &&
      values.indexOf(value) === index,
  );
  const opensFile = item.toolFamily === "read" && item.status === "completed" &&
    Boolean(item.filePath && onArtifactOpen);
  const command = item.toolFamily === "shell";

  return (
    <div
      data-item-id={item.itemId}
      data-item-status={item.status}
      className={cn(
        "group",
        nested ? WORKFLOW_CHILD_CADENCE : WORKFLOW_PARENT_CADENCE,
      )}
    >
      <div className="grid grid-cols-[16px_minmax(0,1fr)] items-center gap-2.5 text-zinc-400">
        <WorkflowStatusIcon item={item} />
        {isInspectable ? (
          <button
            type="button"
            aria-expanded={opensFile ? undefined : expanded}
            aria-label={
              isWebSearch
                ? [label, item.status, sourcesLabel].filter(Boolean).join(", ")
                : `View details for ${label}`
            }
            onClick={() => {
              if (
                opensFile &&
                item.filePath &&
                onArtifactOpen
              ) {
                const parsed = parseReadFileOutput(item.outputContent ?? "");
                onArtifactOpen(
                  item.filePath,
                  parsed?.content ?? item.outputContent ?? "",
                  {
                    refreshFromWorkspace:
                      parsed?.returnedLines === 0 ||
                      !item.outputContent?.trim(),
                    startingLineNumber: parsed ? parsed.offset + 1 : 1,
                  },
                );
                return;
              }
              setExpanded((current) => !current);
            }}
            className="flex min-w-0 items-center text-left transition-colors hover:text-zinc-100"
          >
            <span title={label} className={cn(
              "truncate",
              opensFile && "underline decoration-dotted underline-offset-4",
              item.status === "active" && "turn-lifecycle-shimmer",
            )}>
              {label}
            </span>
            {item.toolFamily === "edit" &&
            (item.additions != null || item.deletions != null) ? (
              <span className="ml-2 inline-flex gap-1.5 font-mono text-[length:var(--lc-text-meta)] font-normal">
                <span className="text-emerald-400">+{item.additions ?? 0}</span>
                <span className="text-red-400">-{item.deletions ?? 0}</span>
              </span>
            ) : null}
            {item.status === "declined" ||
            item.status === "interrupted" ? (
              <span className="ml-2 shrink-0">{item.status}</span>
            ) : null}
            {sourcesLabel && (
              <span className="ml-2 whitespace-nowrap text-[length:var(--lc-text-meta)] tabular-nums text-zinc-500">
                {sourcesLabel}
              </span>
            )}
            {!opensFile && <ChevronDown
              className={cn(
                "ml-1 h-3.5 w-3.5 shrink-0 transition",
                nested && !expanded && "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100",
                expanded && "rotate-180",
              )}
              aria-hidden="true"
            />}
          </button>
        ) : (
          <div className="min-w-0 text-zinc-100">
            {isCommentary ? (
              <div className="py-1 text-[length:var(--lc-text-body)] leading-7">
                <MarkdownMessageContent content={text ?? ""} isReply />
              </div>
            ) : (
              <span>{label}</span>
            )}
          </div>
        )}
      </div>
      {expanded && item.toolFamily === "edit" && item.diffPreview ? (
        <InlineEditPreview item={item} turnDiff={turnDiff} />
      ) : null}
      {expanded && item.webSearchResults && (
        <WebSearchSources results={item.webSearchResults} />
      )}
      {expanded &&
      command ? (
        <InlineShellOutput item={item} />
      ) : null}
      {expanded &&
      detailLines.length > 0 &&
      !item.webSearchResults &&
      !item.diffPreview &&
      !command ? (
        <div className="ml-6 mt-1 max-h-40 overflow-auto rounded-md border border-zinc-800 bg-zinc-950/70 px-3 py-2 font-mono text-[length:var(--lc-text-meta)] leading-5 text-zinc-400">
          {detailLines.map((line) => (
            <div key={line} className="whitespace-pre-wrap break-words">
              {line}
            </div>
          ))}
        </div>
      ) : null}
      {item.kind === "plan" && item.planSteps.length > 0 ? (
        <div className="ml-6 text-zinc-500">
          {item.planSteps.filter((step) => step.status === "completed").length}/
          {item.planSteps.length} steps
        </div>
      ) : null}
    </div>
  );
});

function InlineEditPreview({
  item,
  turnDiff,
}: {
  item: WorkflowItem;
  turnDiff: TurnDiffPayload | null;
}) {
  const diff =
    turnDiff && item.filePath
      ? buildDiffContentFromTurnDiff(turnDiff, item.filePath)
      : null;

  if (diff) {
    return (
      <div className="mt-2 min-w-0 overflow-hidden rounded-xl border border-zinc-800 bg-black">
        <DiffViewer
          diff={diff}
          className="max-h-80 min-w-0"
          layout="stacked"
          wordWrap={false}
          showHeader={false}
          showFileSummary
          fileSummaryLayout="inline"
        />
      </div>
    );
  }

  return (
    <div className="mt-2 overflow-hidden rounded-lg border border-zinc-800 bg-[#0c0c0e]">
      <div className="flex items-center justify-between border-b border-zinc-800 px-3 py-2 text-[length:var(--lc-text-meta)]">
        <span className="truncate font-mono text-zinc-300">
          {item.filePath ?? "Edited file"}
        </span>
        <span className="shrink-0 font-mono">
          <span className="text-emerald-400">+{item.additions ?? 0}</span>
          <span className="ml-2 text-red-400">-{item.deletions ?? 0}</span>
        </span>
      </div>
      <div className="max-h-64 overflow-auto font-mono text-[length:var(--lc-text-meta)] leading-5">
        {item.diffPreview?.split("\n").map((line, index) => (
          <div
            key={`${index}:${line}`}
            className={cn(
              "whitespace-pre-wrap break-words px-3",
              line.startsWith("+")
                ? "bg-emerald-950/35 text-emerald-300"
                : line.startsWith("-")
                  ? "bg-red-950/35 text-red-300"
                  : "text-zinc-400",
            )}
          >
            {line}
          </div>
        ))}
      </div>
    </div>
  );
}

function InlineShellOutput({ item }: { item: WorkflowItem }) {
  const output = item.outputContent || item.outputSummary || item.detail || item.text;

  return (
    <div
      role="region"
      aria-label="Command details"
      className="mt-2 overflow-hidden rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 text-[length:var(--lc-text-meta)] leading-relaxed text-zinc-400"
    >
      <div className="mb-2">Shell</div>
      <div tabIndex={0} className="max-h-60 overflow-auto whitespace-pre-wrap break-words font-mono">
        {item.command && (
          <div className="text-zinc-200">
            <span className="mr-2 text-zinc-400">$</span>
            {item.command}
          </div>
        )}
        {output && <pre className="mt-1 whitespace-pre-wrap break-words">{output}</pre>}
      </div>
      <div className="mt-2 flex items-center justify-end gap-1 capitalize">
        {item.status === "completed" ? <><Check aria-hidden="true" className="size-4" />Success</> : item.status}
      </div>
    </div>
  );
}

function resolveItemLabel(item: WorkflowItem, nested = false): string {
  const target = item.filePath ?? item.inputSummary;
  if (item.status === "failed" && item.toolFamily !== "shell") {
    const action = item.toolFamily === "read" ? "Read" : item.toolFamily === "edit" ? "Edit"
      : item.toolFamily === "search" ? "Search" : "Tool";
    const subject = target || item.safeSummary || item.toolName;
    return subject ? `${action} failed (${subject})` : `${action} failed`;
  }
  if (target && item.toolFamily === "read") {
    return `${item.status === "active" ? "Reading" : "Read"} ${target}`;
  }
  if (target && item.toolFamily === "edit") {
    if (item.editChange === "created") {
      return `${item.status === "active" ? "Creating" : "Created"} ${target}`;
    }
    return `${item.status === "active" ? "Editing" : "Edited"} ${target}`;
  }
  if (item.toolFamily === "shell") {
    if (!nested && item.status === "completed" && (item.toolName === "git_status" || item.toolName === "git_diff")) {
      return "Ran command";
    }
    const command = item.command?.trim();
    if (item.status === "failed") return command ? `Command failed (${command})` : "Command failed";
    if (item.status === "declined" || item.status === "interrupted") return command || "Command";
    return `${item.status === "active" ? "Running" : "Ran"} ${command || "command"}`;
  }
  if (item.toolFamily === "search" && item.inputSummary) {
    return `${item.status === "active" ? "Searching" : "Searched"} for ${item.inputSummary}`;
  }
  if (item.toolFamily === "web" && item.inputSummary) {
    return `${item.status === "active" ? "Searching" : "Searched"} the web for ${item.inputSummary}`;
  }
  if (item.toolFamily === "image") {
    return (
      item.safeSummary ??
      (item.status === "active" ? "Viewing images" : "Viewed images")
    );
  }
  return item.safeSummary ?? item.toolFamily ?? humanizeKind(item.kind);
}

function WorkflowStatusIcon({ item }: { item: WorkflowItem }) {
  const Icon = item.status === "interrupted" ? Square : toolIcon(item);
  return <Icon aria-hidden="true" className={cn("size-4", item.status === "active" && "motion-safe:animate-pulse")} />;
}

function toolIcon(item?: WorkflowItem): LucideIcon {
  switch (item?.toolFamily) {
    case "read":
      return BookOpen;
    case "search":
      return Search;
    case "edit":
      return FilePenLine;
    case "shell":
      return SquareTerminal;
    case "git":
      return GitBranch;
    case "web":
      return Globe;
    case "browser":
      return Monitor;
    case "image":
      return Images;
    default:
      return Wrench;
  }
}

function humanizeKind(kind: WorkflowItem["kind"]): string {
  return kind.replaceAll("_", " ");
}
