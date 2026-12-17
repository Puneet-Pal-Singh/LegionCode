import type { ActiveWorkflowTraceProjection } from "@legioncode/sdk";
import { WorkflowRequestRow } from "./WorkflowRequestRow.js";
import { useState, type ReactNode } from "react";
import {
  BookOpen,
  Check,
  CircleAlert,
  Copy,
  FilePenLine,
  GitBranch,
  Globe,
  Images,
  Search,
  Square,
  Terminal,
  Wrench,
  ChevronRight,
  Hand,
  ListChecks,
  ListTree,
  type LucideIcon,
} from "lucide-react";
import {
  buildActiveWorkflowTrace,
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
import { buildDiffContentFromPatch, readFilePatchFromDiff } from "@repo/shared-types";

const ACTIVITY_ROW = "min-h-6 py-0.5 text-sm leading-5";
const ACTIVITY_ACTION = "rounded-sm text-zinc-400 transition-colors hover:text-white focus-visible:text-white";

interface WorkflowTimelineProps {
  segments: readonly ToolActivitySegment[];
  turnDiff: TurnDiffPayload | null;
  showThinkingState: boolean;
  onArtifactOpen?: ArtifactOpenHandler;
}

export function WorkflowTimeline({
  segments,
  turnDiff,
  showThinkingState,
  onArtifactOpen,
}: WorkflowTimelineProps) {
  const activeTrace = showThinkingState
    ? buildActiveWorkflowTrace(segments)
    : null;
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2" data-testid="workflow-tool-viewport">
      {segments.map((segment) =>
        activeTrace?.consumedSegmentKeys.includes(segment.key) ? null : (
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
}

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
              : workflowGroupIcon(children)
      }
      hasChildren={children.length > 0}
      titleTestId="active-workflow-title"
      state={state}
    >
      {children.map((item) => (
        <WorkflowItemRow
          key={item.itemId}
          item={item}
          turnDiff={turnDiff}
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

  if (request)
    return (
      <WorkflowRequestRow item={request} className={ACTIVITY_ROW} />
    );

  if (commentary) {
    return (
      <div className={ACTIVITY_ROW}>
        <MarkdownMessageContent content={itemDisplayText(commentary) ?? ""} />
      </div>
    );
  }

  if (reasoning) {
    return (
      <div className={cn(ACTIVITY_ROW, "text-zinc-400 [&_div]:text-inherit")}>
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
    <div className="space-y-2">
      {segment.reasoning && segment.children.length === 0 ? (
        <div className={cn(ACTIVITY_ROW, "text-zinc-400")}>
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
            active={segment.isActive}
            hasChildren
            icon={workflowGroupIcon(segment.children)}
          >
            {segment.children.map((item) => (
              <WorkflowItemRow
                key={item.itemId}
                item={item}
                turnDiff={turnDiff}
                onArtifactOpen={onArtifactOpen}
              />
            ))}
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
  titleTestId,
  state,
  icon: Icon = Wrench,
  children,
}: {
  title: string;
  active: boolean;
  hasChildren: boolean;
  titleTestId?: string;
  state?: ActiveWorkflowTraceProjection["state"];
  icon?: LucideIcon | null;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);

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
          "flex max-w-full items-center gap-2 text-left",
          ACTIVITY_ACTION,
          ACTIVITY_ROW,
        )}
      >
        {Icon ? <Icon className="h-4 w-4 shrink-0 text-zinc-400" aria-hidden="true" /> : null}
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
        <div className="relative ml-2 mt-2 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2 pl-4 before:absolute before:inset-y-0 before:left-0 before:w-px before:bg-zinc-800">
          {children}
        </div>
      ) : null}
    </div>
  );
}

function WorkflowItemRow({
  item,
  turnDiff,
  onArtifactOpen,
}: {
  item: WorkflowItem;
  turnDiff: TurnDiffPayload | null;
  onArtifactOpen?: ArtifactOpenHandler;
}) {
  const [expanded, setExpanded] = useState(false);
  const text = itemDisplayText(item);
  if (item.kind === "approval_request" || item.kind === "user_input_request") {
    return (
      <WorkflowRequestRow
        item={item}
        className={ACTIVITY_ROW}
      />
    );
  }
  const isCommentary = item.kind === "commentary";
  const isInspectable =
    !isCommentary &&
    item.kind !== "reasoning" &&
    item.kind !== "assistant_message" &&
    item.kind !== "user_message";
  const label = resolveItemLabel(item);
  const command = item.toolFamily === "shell" ? resolveShellCommand(item) : null;
  const isRead = item.toolFamily === "read";
  const isEdit = item.toolFamily === "edit";
  const isSearch = item.toolFamily === "search" || item.toolFamily === "web";
  const filePath = isRead || isEdit ? item.filePath : null;
  const fileName = filePath?.split("/").pop();
  const openFile = filePath && onArtifactOpen ? () => {
    if (isEdit) {
      onArtifactOpen(filePath, "", { refreshFromWorkspace: true });
      return;
    }
    const parsed = parseReadFileOutput(item.outputContent ?? "");
    onArtifactOpen(filePath, parsed?.content ?? item.outputContent ?? "", {
      refreshFromWorkspace: parsed?.returnedLines === 0 || !item.outputContent?.trim(),
      startingLineNumber: parsed ? parsed.offset + 1 : 1,
    });
  } : null;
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
  const toggleDetails = () => setExpanded((current) => !current);
  const chevron = (
    <ChevronRight
      className={cn("h-3.5 w-3.5 shrink-0 transition-transform", expanded && "rotate-90")}
      aria-hidden="true"
    />
  );
  const status = item.status === "failed"
    ? <span className="shrink-0 text-red-400">Failed</span>
    : null;
  const isFileRow = isRead || isEdit;
  return (
    <div
      data-item-id={item.itemId}
      data-item-status={item.status}
      className={ACTIVITY_ROW}
    >
      {isFileRow || isSearch ? (
        <div className="flex min-w-0 items-start gap-2 text-zinc-400">
          <WorkflowStatusIcon item={item} />
          <div className="flex min-w-0 items-center gap-1.5">
            {fileName && filePath ? (
              <>
                <span className="shrink-0">{label.slice(0, -filePath.length).trim()}</span>
                {openFile ? (
                  <button
                    type="button"
                    className={cn("min-w-0 truncate text-left underline decoration-dotted underline-offset-4", ACTIVITY_ACTION)}
                    title={filePath}
                    aria-label={`Open ${filePath}`}
                    onClick={openFile}
                  >
                    {fileName}
                  </button>
                ) : (
                  <span className="min-w-0 truncate" title={filePath}>{fileName}</span>
                )}
              </>
            ) : (
              <span className="truncate" title={label}>{label}</span>
            )}
            {isEdit ? <EditLineCounts item={item} /> : null}
            {status}
            {isEdit && (item.diffPreview || detailLines.length > 0) ? (
              <button
                type="button"
                aria-expanded={expanded}
                aria-label={`View details for ${label}`}
                onClick={toggleDetails}
                className="shrink-0 rounded-sm p-0.5"
              >
                {chevron}
              </button>
            ) : null}
          </div>
        </div>
      ) : isInspectable ? (
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={`View details for ${label}`}
          onClick={toggleDetails}
          className={cn("flex max-w-full items-start gap-2 text-left", ACTIVITY_ACTION)}
        >
          <WorkflowStatusIcon item={item} />
          <span className="flex min-w-0 items-center gap-1.5">
            <span
              className={cn("truncate", item.status === "active" && "turn-lifecycle-shimmer")}
              title={label}
            >
              {label}
            </span>
            {command ? (
              <span className="min-w-0 truncate font-mono" title={command}>{command}</span>
            ) : null}
            {status}
            {chevron}
          </span>
        </button>
      ) : (
        <div className="flex items-start gap-2 text-zinc-400">
          <WorkflowStatusIcon item={item} />
          {isCommentary ? <MarkdownMessageContent content={text ?? ""} /> : <span>{label}</span>}
        </div>
      )}
      {expanded && item.toolFamily === "edit" && item.diffPreview ? (
        <InlineEditPreview item={item} turnDiff={turnDiff} />
      ) : null}
      {expanded &&
      item.toolFamily === "shell" &&
      (command || item.outputContent || item.outputSummary) ? (
        <InlineShellOutput item={item} command={command} />
      ) : null}
      {expanded &&
      detailLines.length > 0 &&
      !item.diffPreview &&
      item.toolFamily !== "shell" ? (
        <div className="ml-6 mt-1 max-h-40 overflow-auto rounded-md border border-zinc-800 bg-zinc-950/70 px-3 py-2 font-mono text-xs leading-5 text-zinc-400">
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
}

function InlineEditPreview({
  item,
  turnDiff,
}: {
  item: WorkflowItem;
  turnDiff: TurnDiffPayload | null;
}) {
  const path = item.filePath;
  const savedPatch = turnDiff && path ? readFilePatchFromDiff(turnDiff.patch, path) : null;
  const diff = savedPatch && path ? buildDiffContentFromPatch(savedPatch, path) : null;
  const file = diff ? turnDiff?.files.find((entry) => entry.path === path || entry.previousPath === path) : null;
  const patch = savedPatch ?? item.diffPreview;
  const [copied, setCopied] = useState(false);
  return (
    <div className="ml-6 mt-1.5 min-w-0 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950">
      <div className="flex items-center gap-2 border-b border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-300">
        <span className="min-w-0 flex-1 truncate" title={item.filePath ?? undefined}>
          {item.filePath ?? "Edited file"}
        </span>
        <EditLineCounts item={file ?? item} />
        {patch ? (
          <button
            type="button"
            aria-label={copied ? "Copied diff" : "Copy displayed diff"}
            title={copied ? "Copied diff" : "Copy displayed diff"}
            className={cn(ACTIVITY_ACTION, "shrink-0 p-1")}
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(patch);
                setCopied(true);
              } catch {
                setCopied(false);
              }
            }}
          >
            {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
          </button>
        ) : null}
      </div>
      {diff ? (
        <DiffViewer
          diff={diff}
          className="max-h-80 min-w-0"
          layout="stacked"
          wordWrap={false}
          showHeader={false}
          showFileSummary={false}
        />
      ) : (
        <div className="max-h-64 overflow-auto font-mono text-xs leading-5" tabIndex={0}>
          {patch?.split("\n").map((line, index) => (
            <div
              key={`${index}:${line}`}
              className={cn(
                "whitespace-pre-wrap break-words px-3",
                line.startsWith("+") && !line.startsWith("+++")
                  ? "bg-emerald-950/35 text-emerald-300"
                  : line.startsWith("-") && !line.startsWith("---")
                    ? "bg-red-950/35 text-red-300"
                    : "text-zinc-400",
              )}
            >
              {line}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function EditLineCounts({ item }: { item: Pick<WorkflowItem, "additions" | "deletions"> }) {
  if (item.additions == null && item.deletions == null) return null;
  return (
    <span className="inline-flex shrink-0 gap-1.5 font-mono tabular-nums">
      {item.additions != null ? <span className="text-emerald-400">+{item.additions}</span> : null}
      {item.deletions != null ? <span className="text-red-400">-{item.deletions}</span> : null}
    </span>
  );
}

const SHELL_STATUS = {
  active: "Running",
  completed: "Succeeded",
  failed: "Failed",
  declined: "Denied",
  interrupted: "Stopped",
} as const;

function InlineShellOutput({ item, command }: { item: WorkflowItem; command: string | null }) {
  const output = item.outputContent || item.outputSummary;
  return (
    <div
      role="region"
      aria-label="Command details"
      className="ml-6 mt-1.5 min-w-0 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950"
    >
      <div className="flex items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-400">
        <span>Shell</span>
        <span className={item.status === "failed" ? "text-red-400" : undefined}>
          {SHELL_STATUS[item.status]}
        </span>
      </div>
      <div tabIndex={0} className="max-h-64 overflow-auto p-3 font-mono text-xs leading-5 focus-visible:outline focus-visible:outline-zinc-500">
        {command ? (
          <pre className="whitespace-pre-wrap break-words text-zinc-200">
            <span className="select-none text-zinc-500" aria-hidden="true">$ </span>
            {command}
          </pre>
        ) : null}
        {output ? (
          <pre className="mt-1 whitespace-pre text-zinc-400">{output}</pre>
        ) : null}
      </div>
    </div>
  );
}

function resolveShellCommand(item: WorkflowItem): string | null {
  if (item.command || item.toolName !== "run_executable" || !item.inputSummary) {
    return item.command ?? item.inputSummary;
  }
  // The Native executable tool publishes a bounded JSON display summary.
  try {
    const input = JSON.parse(item.inputSummary) as { executable?: unknown; args?: unknown };
    if (typeof input.executable === "string" &&
        Array.isArray(input.args) && input.args.every((arg) => typeof arg === "string")) {
      return [input.executable, ...input.args].map((arg) =>
        /^[\w./:-]+$/u.test(arg) ? arg : JSON.stringify(arg)).join(" ");
    }
  } catch { /* A truncated summary remains displayable in its original form. */ }
  return item.inputSummary;
}

function resolveItemLabel(item: WorkflowItem): string {
  const target = item.filePath ?? item.inputSummary;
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
    return item.status === "active" ? "Running command" : "Ran command";
  }
  const active = item.status === "active";
  const searchTarget = item.inputSummary?.trim();
  if (item.toolFamily === "search" && searchTarget) {
    return /^(?:search(?:ing|ed)?|find|match)\b/i.test(searchTarget)
      ? item.safeSummary ?? searchTarget
      : `${active ? "Searching for" : "Searched for"} ${searchTarget}`;
  }
  if (item.toolFamily === "web" && searchTarget) {
    return `${active ? "Searching the web for" : "Searched the web for"} ${searchTarget}`;
  }
  if (item.toolName === "git_status") {
    return active ? "Checking Git status" : "Checked Git status";
  }
  if (item.toolName === "git_diff") {
    return active ? "Reading Git diff" : "Read Git diff";
  }
  if (item.toolFamily === "image") {
    return (
      item.safeSummary ??
      (item.status === "active" ? "Viewing images" : "Viewed images")
    );
  }
  return item.safeSummary ?? (item.toolName || item.toolFamily || item.kind).replace(/[_-]/g, " ")
    .replace(/^./u, (letter) => letter.toUpperCase());
}

function WorkflowStatusIcon({ item }: { item: WorkflowItem }) {
  const Icon = item.status === "failed" ? CircleAlert
    : item.status === "interrupted" ? Square
    : item.kind === "commentary" ? Check
    : toolFamilyIcon(item);
  return (
    <Icon
      className={cn("mt-0.5 h-4 w-4 shrink-0 text-zinc-400", item.status === "active" &&
        "motion-safe:animate-pulse motion-reduce:animate-none")}
      aria-hidden="true"
    />
  );
}

function workflowGroupIcon(items: readonly WorkflowItem[]): LucideIcon {
  const active = items.find((item) => item.status === "active" && item.toolFamily);
  if (active) return toolFamilyIcon(active);
  const tools = items.filter((item) => item.toolFamily);
  const first = tools[0];
  if (!first) return ListTree;
  const icon = toolFamilyIcon(first);
  return tools.every((item) => toolFamilyIcon(item) === icon) ? icon : ListTree;
}

function toolFamilyIcon(item: WorkflowItem): LucideIcon {
  switch (item.toolFamily) {
    case "read": return BookOpen;
    case "search": return Search;
    case "edit": return FilePenLine;
    case "shell": return Terminal;
    case "git": return GitBranch;
    case "web":
    case "browser": return Globe;
    case "image": return Images;
    default: return item.kind === "plan" ? ListChecks : Wrench;
  }
}
