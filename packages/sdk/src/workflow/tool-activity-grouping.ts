import type {
  WorkflowItem,
  WorkflowItemKind,
} from "./turn-workflow-projection.js";
import type { TurnDiffPayload } from "@repo/platform-protocol";
import { visibleReasoningTitle as summaryLine } from "./visible-reasoning-title.js";
import { assistantActivityKey } from "./turn-workflow-projection.js";

export interface ToolActivitySegment {
  readonly key: string;
  readonly reasoning: WorkflowItem | null;
  readonly children: readonly WorkflowItem[];
  readonly familyLabels: readonly string[];
  readonly isActive: boolean;
}

export interface ActiveWorkflowTraceProjection {
  readonly state:
    | "thinking"
    | "tool"
    | "waiting_for_approval"
    | "waiting_for_user_input";
  readonly title: string;
  readonly children: readonly WorkflowItem[];
  readonly consumedSegmentKeys: readonly string[];
}

const HARD_BOUNDARY_KINDS: ReadonlySet<WorkflowItemKind> = new Set([
  "context_compaction",
  "warning",
]);

const answerActivity = new WeakMap<object, {
  start: number;
  diff: TurnDiffPayload | null;
  segments: readonly ToolActivitySegment[];
}>();

export function groupToolActivity(
  items: readonly WorkflowItem[],
  turnDiff: TurnDiffPayload | null = null,
  start = 0,
): readonly ToolActivitySegment[] {
  const key = assistantActivityKey(items);
  const cached = key && answerActivity.get(key);
  if (cached && cached.start === start && cached.diff === turnDiff) return cached.segments;
  const segments: ToolActivitySegment[] = [];
  // Only the open segment is mutable. Finalize its labels and active flag
  // once instead of rebuilding every prefix of a long sequence of tools.
  let first: WorkflowItem | undefined;
  let reasoning: WorkflowItem | null = null;
  let children: WorkflowItem[] = [];
  const filePositions = new Map<string, number>();
  const flush = () => {
    if (!first) return;
    segments.push({
      key: `segment:${first.itemId}`,
      reasoning,
      children,
      familyLabels: deriveFamilyLabels(children),
      isActive: isSegmentActive(reasoning, children),
    });
    first = undefined;
    reasoning = null;
    children = [];
    filePositions.clear();
  };

  for (const source of start ? items.slice(start) : items) {
    const item = enrichEditFromCanonicalTurnDiff(source, turnDiff);
    if (isRequestItem(item)) {
      flush();
      segments.push(createStandaloneSegment(item));
    } else if (item.toolName === "multi_edit") {
      continue;
    } else if (item.kind === "plan") {
      if ((item.status === "active" || item.status === "completed") &&
          (item.safeSummary?.trim() || item.text.trim())) {
        first ??= item;
        reasoning = item;
      }
    } else if (isToolItem(item)) {
      // Navigation noise can disappear here without losing the event log,
      // failures or approval requests. Preserve edit boundaries between checks.
      if (item.toolName === "list_files" && (item.status === "completed" || item.status === "active")) continue;
      first ??= item;
      if (item.toolName === "git_status" || item.toolName === "git_diff") {
        const command = item.command ?? (item.toolName === "git_status" ? "git status" : "git diff");
        const previous = children.at(-1);
        if (item.status === "completed" && previous?.status === "completed" &&
            previous.toolName === item.toolName && previous.inputSummary === item.inputSummary &&
            previous.command === command && previous.filePath === item.filePath &&
            previous.detail === item.detail && previous.text === item.text &&
            previous.outputSummary === item.outputSummary && previous.outputContent === item.outputContent) continue;
        appendTool(children, filePositions, { ...item, toolFamily: "shell", command });
      } else {
        appendTool(children, filePositions, item);
      }
    } else {
      flush();
      if (item.kind === "commentary" || item.kind === "reasoning" || HARD_BOUNDARY_KINDS.has(item.kind)) {
        segments.push(createStandaloneSegment(item));
      }
    }
  }
  flush();
  if (key) answerActivity.set(key, { start, diff: turnDiff, segments });
  return segments;
}

type EditIndex = {
  patch: string;
  files: TurnDiffPayload["files"];
  byPath: Map<string, TurnDiffPayload["files"][number]>;
  sections?: Map<string, string>;
};

const editIndexes = new WeakMap<TurnDiffPayload, EditIndex>();

function editIndex(diff: TurnDiffPayload): EditIndex {
  const existing = editIndexes.get(diff);
  if (existing && existing.patch === diff.patch && existing.files === diff.files) return existing;
  const byPath: EditIndex["byPath"] = new Map();
  for (const file of diff.files) {
    // Preserve the first matching file, including matches on a previous name.
    if (!byPath.has(file.path)) byPath.set(file.path, file);
    if (file.previousPath && !byPath.has(file.previousPath)) byPath.set(file.previousPath, file);
  }
  const index = { patch: diff.patch, files: diff.files, byPath };
  editIndexes.set(diff, index);
  return index;
}

function enrichEditFromCanonicalTurnDiff(
  item: WorkflowItem,
  turnDiff: TurnDiffPayload | null,
): WorkflowItem {
  if (
    item.toolFamily !== "edit" ||
    !item.filePath ||
    item.status !== "completed"
  ) {
    return item;
  }
  const index = turnDiff && editIndex(turnDiff);
  const changedFile = index?.byPath.get(item.filePath);
  if (!index || !changedFile) {
    const excerpt = item.editExcerpt;
    return !item.diffPreview && excerpt ? {
      ...item,
      diffPreview: excerpt.text,
      additions: excerpt.replaceAll ? null : excerpt.additions,
      deletions: excerpt.replaceAll ? null : excerpt.deletions,
    } : item;
  }

  return {
    ...item,
    diffPreview: extractFilePatch(index, changedFile.path) ?? item.diffPreview,
    additions: changedFile.additions,
    deletions: changedFile.deletions,
  };
}

function extractFilePatch(index: EditIndex, filePath: string): string | null {
  // Keep raw Git text for previews. The review pane's parsed hunks omit
  // headers and cannot reproduce this representation.
  if (!index.sections) {
    index.sections = new Map();
    for (const section of index.patch.split(/(?=^diff --git )/mu)) {
      const header = section.split("\n", 1)[0] ?? "";
      // A path containing spaces can itself contain " b/". Match the same
      // header suffixes as the previous per-file search, in patch order.
      for (let pos = header.indexOf(" b/"); pos >= 0; pos = header.indexOf(" b/", pos + 3)) {
        const path = header.slice(pos + 3);
        if (index.byPath.has(path) && !index.sections.has(path)) index.sections.set(path, section);
      }
    }
  }
  const section = index.sections.get(filePath) ?? (index.files.length === 1 ? index.patch : null);
  return section?.trim().slice(0, 16_000) || null;
}

function appendTool(
  children: WorkflowItem[],
  positions: Map<string, number>,
  item: WorkflowItem,
): void {
  const target = item.toolFamily === "read" || item.toolFamily === "edit"
    ? activityTarget(item) : null;
  if (target) {
    const key = `${item.toolFamily}:${target}`;
    const index = positions.get(key);
    if (index !== undefined) {
      const original = children[index]!;
      children[index] = {
        ...item,
        outputContent: selectCoalescedOutputContent(original, item),
        itemId: original.itemId,
        sequence: original.sequence,
        startedAt: original.startedAt,
      };
      return;
    }
    positions.set(key, children.length);
  }
  children.push(item);
}

function selectCoalescedOutputContent(
  previous: WorkflowItem,
  current: WorkflowItem,
): string | null {
  if (
    current.toolFamily === "read" &&
    current.outputContent?.includes("returnedLines=0")
  ) {
    return previous.outputContent ?? current.outputContent;
  }
  return current.outputContent ?? previous.outputContent;
}

function activityTarget(item: WorkflowItem): string | null {
  return item.filePath?.trim() || item.inputSummary?.trim() || null;
}

function isToolItem(item: WorkflowItem): boolean {
  return (
    item.kind === "tool_call" ||
    item.kind === "command_execution" ||
    item.kind === "file_change"
  );
}

function isRequestItem(item: WorkflowItem): boolean {
  return item.kind === "approval_request" || item.kind === "user_input_request";
}

function createStandaloneSegment(item: WorkflowItem): ToolActivitySegment {
  return {
    key: `segment:${item.itemId}`,
    reasoning: null,
    children: [item],
    familyLabels: [getItemFamilyLabel(item)],
    isActive: item.status === "active",
  };
}

function deriveFamilyLabels(children: readonly WorkflowItem[]): readonly string[] {
  // Repeated reads/edits can update an earlier slot, not just the last one.
  if (children.length === 0) return [];
  if (children.length === 1) return [getItemFamilyLabel(children[0]!)];
  const labels = new Set<string>();
  for (const child of children) labels.add(getItemFamilyLabel(child));
  return [...labels];
}

function getItemFamilyLabel(item: WorkflowItem): string {
  switch (item.kind) {
    case "context_compaction":
      return "context compaction";
    case "warning":
      return "warning";
    default:
      break;
  }
  return item.toolFamily ?? "tool calls";
}

export function buildSegmentTitle(segment: ToolActivitySegment): string {
  // Keep a public progress heading stable as its child tools start and settle.
  const heading = summaryLine(segment.reasoning?.safeSummary ?? "");
  if (heading && heading !== "Thinking") return heading;
  if (segment.isActive) {
    const activeTool = segment.children.find(isActiveToolItem);
    const activeToolTitle = visibleActivityTitle(activeTool);
    if (activeToolTitle) {
      return activeToolTitle;
    }

    const reasoningTitle = visibleReasoningTitle(segment.reasoning);
    if (reasoningTitle) {
      return reasoningTitle;
    }
  }

  const labels = segment.familyLabels;
  if (labels.length === 0) {
    return segment.reasoning?.safeSummary?.trim() || "Thinking";
  }
  return labels.map(toActivityPhrase).join(", ");
}

export function buildActiveWorkflowTrace(
  segments: readonly ToolActivitySegment[],
): ActiveWorkflowTraceProjection {
  let activeSegment: ToolActivitySegment | undefined;
  let pendingRequest: WorkflowItem | undefined;
  // Prefer the newest pending approval to any pending question, preserving
  // the order within each segment without flattening the whole timeline.
  for (let index = segments.length - 1; index >= 0; index--) {
    const segment = segments[index]!;
    for (const item of segment.children) {
      if (!activeSegment && isActiveToolItem(item)) activeSegment = segment;
      if (pendingRequest?.kind !== "approval_request" && isRequestItem(item) &&
          item.request?.state === "pending" && (!pendingRequest || item.kind === "approval_request")) {
        pendingRequest = item;
      }
    }
    if (activeSegment && pendingRequest?.kind === "approval_request") break;
  }
  const currentSegments = collectCurrentTraceSegments(segments);
  // A permission request has its own history row, while its original tool
  // remains active until the tool's canonical completion event arrives.
  const traceSegments =
    activeSegment && !currentSegments.includes(activeSegment)
      ? [activeSegment, ...currentSegments]
      : currentSegments;
  const children: WorkflowItem[] = [];
  const consumedSegmentKeys: string[] = [];
  for (const segment of traceSegments) {
    consumedSegmentKeys.push(segment.key);
    for (const item of segment.children) {
      if (isToolItem(item) || isRequestItem(item)) children.push(item);
    }
  }
  if (pendingRequest) {
    return {
      state:
        pendingRequest.kind === "approval_request"
          ? "waiting_for_approval"
          : "waiting_for_user_input",
      title:
        pendingRequest.kind === "approval_request"
          ? "Awaiting approval"
          : "Waiting for your answer",
      children,
      consumedSegmentKeys,
    };
  }
  if (activeSegment) {
    return {
      state: "tool",
      title: buildSegmentTitle(activeSegment),
      children,
      consumedSegmentKeys,
    };
  }

  // A generic waiting indicator must not swallow the last completed group.
  const current = segments.at(-1);
  const standalone = current?.children.length === 1 && current.children[0]?.kind === "reasoning"
    ? current.children[0] : null;
  const summary = standalone
    ? summaryLine(standalone.safeSummary ?? "")
    : current?.reasoning && visibleReasoningTitle(current.reasoning, false);
  const hasHeading = summary && summary !== "Thinking";
  return {
    state: "thinking",
    title: summary || "Thinking",
    children: hasHeading ? children : [],
    consumedSegmentKeys: standalone && summary && current ? [current.key] : hasHeading ? consumedSegmentKeys : [],
  };
}

function collectCurrentTraceSegments(
  segments: readonly ToolActivitySegment[],
): readonly ToolActivitySegment[] {
  const current: ToolActivitySegment[] = [];
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index]!;
    if (
      segment.children.some(
        (item) => item.kind === "commentary" || item.kind === "reasoning",
      )
    ) {
      break;
    }
    if (segment.children.some((item) => HARD_BOUNDARY_KINDS.has(item.kind))) {
      break;
    }
    if (
      segment.children.some(
        (item) => isRequestItem(item) && item.request?.state !== "pending",
      )
    ) {
      break;
    }
    if (
      segment.reasoning ||
      segment.children.some((item) => isToolItem(item) || isRequestItem(item))
    ) {
      current.push(segment);
    }
  }
  return current.reverse();
}

/**
 * Returns the short, user-visible status for a workflow segment.
 *
 * Only display-safe lifecycle fields are considered here. In particular, the
 * projection never turns private reasoning into a status title. Active tool
 * display data wins while a command is running; the already-visible reasoning
 * or plan summary remains as the stable fallback between tool calls.
 */
function visibleActivityTitle(item: WorkflowItem | undefined): string | null {
  if (!item) return null;
  return compactActivityTitle(
    structuredToolActivityTitle(item) ??
      item.safeSummary ??
      item.detail ??
      item.inputSummary ??
      humanizeToolName(item.toolName),
  );
}

function visibleReasoningTitle(
  item: WorkflowItem | null,
  useFallback = true,
): string | null {
  if (!item) return null;
  const visibleTitle = summaryLine(
    item.safeSummary ?? item.text ?? item.detail,
  );
  if (visibleTitle) return visibleTitle;
  return useFallback ? "Thinking" : null;
}

function isActiveToolItem(item: WorkflowItem): boolean {
  return item.status === "active" && isToolItem(item);
}

function isSegmentActive(
  reasoning: WorkflowItem | null,
  children: readonly WorkflowItem[],
): boolean {
  return reasoning?.status === "active" || children.some(isActiveToolItem);
}

function compactActivityTitle(value: string | null | undefined): string | null {
  const normalized = value?.replace(/\s+/g, " ").trim();
  return normalized || null;
}

function structuredToolActivityTitle(item: WorkflowItem): string | null {
  const active = item.status === "active";
  if (item.toolFamily === "web" && item.toolName === "web_search") {
    const action = active
      ? "Searching the web"
      : item.status === "completed"
        ? "Searched the web"
        : "Web search";
    return item.inputSummary ? `${action} for “${item.inputSummary}”` : action;
  }
  const inputTarget = stripToolActionPrefix(item.inputSummary);
  const displayTarget = stripToolActionPrefix(item.safeSummary ?? item.detail);
  const toolTarget = stripToolActionPrefix(humanizeToolName(item.toolName));
  switch (item.toolFamily) {
    case "read":
      return formatToolTarget(
        active ? "Reading" : "Read",
        item.filePath ?? inputTarget ?? displayTarget ?? toolTarget,
      );
    case "search":
      return formatToolTarget(
        active ? "Searching" : "Searched",
        inputTarget ?? displayTarget ?? toolTarget,
      );
    case "edit":
      return formatToolTarget(
        editActivityVerb(active, item.editChange),
        item.filePath ?? inputTarget ?? displayTarget ?? toolTarget,
      );
    case "shell":
      return formatToolTarget(
        active ? "Running" : "Ran",
        item.command ?? inputTarget ?? displayTarget ?? toolTarget,
      );
    case "git":
      return formatToolTarget(
        active ? "Running" : "Ran",
        item.command ?? inputTarget ?? displayTarget ?? toolTarget,
      );
    case "web":
    case "browser":
      return formatToolTarget(
        active ? "Searching" : "Searched",
        inputTarget ?? displayTarget ?? toolTarget,
      );
    default:
      return null;
  }
}

function editActivityVerb(
  active: boolean,
  change: WorkflowItem["editChange"],
): string {
  if (change === "created") return active ? "Creating" : "Created";
  return active ? "Editing" : "Edited";
}

function formatToolTarget(verb: string, target: string | null): string | null {
  const normalized = target?.replace(/\s+/gu, " ").trim();
  return normalized ? `${verb} ${normalized}` : null;
}

function stripToolActionPrefix(value: string | null): string | null {
  const normalized = value?.replace(/\s+/gu, " ").trim();
  if (!normalized) return null;
  return normalized.replace(
    /^(?:read(?:ing)?|search(?:ed|ing)?|edit(?:ed|ing)?|creat(?:ed|ing)|run(?:ning)?|ran|list(?:ed|ing)?|view(?:ed|ing)?)\s+/iu,
    "",
  );
}

function humanizeToolName(value: string | null): string | null {
  const normalized = value
    ?.replace(/[_-]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (!normalized) return null;
  return normalized.charAt(0).toUpperCase() + normalized.slice(1);
}

function toActivityPhrase(label: string): string {
  switch (label.toLowerCase()) {
    case "read":
      return "read files";
    case "search":
      return "searched files";
    case "edit":
      return "edited files";
    case "shell":
      return "ran commands";
    case "git":
      return "used Git";
    case "web":
    case "browser":
      return "searched the web";
    case "context compaction":
      return "compacted context";
    case "warning":
      return "reported a warning";
    case "tool calls":
      return "used a tool";
    default:
      return `used ${label}`;
  }
}
