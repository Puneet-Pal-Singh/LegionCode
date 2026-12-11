import type {
  WorkflowDelegation,
  WorkflowItem,
  WorkflowItemKind,
} from "./turn-workflow-projection.js";
import type { TurnDiffPayload } from "@repo/platform-protocol";
import { visibleReasoningTitle as summaryLine } from "./visible-reasoning-title.js";

export interface ToolActivitySegment {
  readonly key: string;
  readonly reasoning: WorkflowItem | null;
  readonly children: readonly WorkflowItem[];
  readonly familyLabels: readonly string[];
  readonly isActive: boolean;
  readonly delegations?: readonly WorkflowDelegation[];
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

export function groupToolActivity(
  items: readonly WorkflowItem[],
  turnDiff: TurnDiffPayload | null = null,
  delegations: readonly WorkflowDelegation[] = [],
): readonly ToolActivitySegment[] {
  const segments: ToolActivitySegment[] = [];
  let current: ToolActivitySegment | null = null;
  const pendingDelegations = [...delegations].sort(
    (left, right) => left.firstSequence - right.firstSequence,
  );
  let delegationIndex = 0;

  for (const sourceItem of items) {
    let delegation = pendingDelegations[delegationIndex];
    while (delegation && delegation.firstSequence < sourceItem.sequence) {
      appendDelegationSegment(segments, delegation);
      current = null;
      delegation = pendingDelegations[++delegationIndex];
    }
    const item = enrichEditFromCanonicalTurnDiff(sourceItem, turnDiff);
    current = groupWorkflowItem(segments, current, item);
  }
  for (const delegation of pendingDelegations.slice(delegationIndex)) {
    appendDelegationSegment(segments, delegation);
  }

  return segments;
}

function appendDelegationSegment(
  segments: ToolActivitySegment[],
  delegation: WorkflowDelegation,
): void {
  const previous = segments.at(-1);
  const isActive = delegation.status === "working";
  if (previous?.delegations) {
    segments[segments.length - 1] = {
      ...previous,
      delegations: [...previous.delegations, delegation],
      isActive: previous.isActive || isActive,
    };
    return;
  }
  segments.push({
    key: `delegation:${delegation.delegationId}`,
    reasoning: null,
    children: [],
    familyLabels: [],
    isActive,
    delegations: [delegation],
  });
}

function groupWorkflowItem(
  segments: ToolActivitySegment[],
  current: ToolActivitySegment | null,
  item: WorkflowItem,
): ToolActivitySegment | null {
  if (isRequestItem(item)) {
    segments.push(createStandaloneSegment(item));
    return null;
  }
  if (item.toolName === "multi_edit") return current;
  if (item.kind === "commentary") {
    segments.push(createStandaloneSegment(item));
    return null;
  }
  if (item.kind === "reasoning") {
    segments.push(createStandaloneSegment(item));
    return null;
  }
  if (item.kind === "plan") {
    return appendReasoningSegment(segments, current, item) ?? current;
  }
  if (isToolItem(item)) {
    return appendToolItem(segments, current, item);
  }
  if (HARD_BOUNDARY_KINDS.has(item.kind)) {
    segments.push(createStandaloneSegment(item));
  }
  return null;
}

function appendReasoningSegment(
  segments: ToolActivitySegment[],
  current: ToolActivitySegment | null,
  item: WorkflowItem,
): ToolActivitySegment | null {
  const hasContent = Boolean(item.safeSummary?.trim() || item.text.trim());
  if (
    !hasContent ||
    (item.status !== "active" && item.status !== "completed")
  ) {
    return null;
  }
  if (current) {
    const updated = {
      ...current,
      reasoning: item,
      isActive: isSegmentActive(item, current.children),
    };
    segments[segments.length - 1] = updated;
    return updated;
  }
  const created = createSegment(item);
  segments.push(created);
  return created;
}

function appendToolItem(
  segments: ToolActivitySegment[],
  current: ToolActivitySegment | null,
  item: WorkflowItem,
): ToolActivitySegment {
  const segment = shouldStartToolSegment(current)
    ? createSegment(item)
    : current!;
  if (segment !== current) segments.push(segment);
  const children = coalesceRepeatedFileActivity(segment.children, item);
  const next = {
    ...segment,
    children,
    familyLabels: deriveFamilyLabels(children.slice(0, -1), item),
    isActive: isSegmentActive(segment.reasoning, children),
  };
  segments[segments.length - 1] = next;
  return next;
}

function shouldStartToolSegment(current: ToolActivitySegment | null): boolean {
  return (
    !current ||
    (current.children.length > 0 &&
      !current.children.some(isToolItem) &&
      !current.children.every((item) => item.kind === "commentary"))
  );
}

function enrichEditFromCanonicalTurnDiff(
  item: WorkflowItem,
  turnDiff: TurnDiffPayload | null,
): WorkflowItem {
  if (
    item.toolFamily !== "edit" ||
    !item.filePath ||
    !turnDiff ||
    item.diffPreview
  ) {
    return item;
  }
  const changedFile = turnDiff.files.find(
    (candidate) =>
      candidate.path === item.filePath ||
      candidate.previousPath === item.filePath,
  );
  if (!changedFile) return item;

  return {
    ...item,
    diffPreview: extractFilePatch(turnDiff, changedFile.path),
    additions: item.additions ?? changedFile.additions,
    deletions: item.deletions ?? changedFile.deletions,
  };
}

function extractFilePatch(
  turnDiff: TurnDiffPayload,
  filePath: string,
): string | null {
  const sections = turnDiff.patch.split(/(?=^diff --git )/mu).filter(Boolean);
  const section =
    sections.find((candidate) => {
      const header = candidate.split("\n", 1)[0] ?? "";
      return (
        header === `diff --git a/${filePath} b/${filePath}` ||
        header.endsWith(` b/${filePath}`)
      );
    }) ?? (turnDiff.files.length === 1 ? turnDiff.patch : null);
  return section?.trim().slice(0, 16_000) || null;
}

function coalesceRepeatedFileActivity(
  children: readonly WorkflowItem[],
  item: WorkflowItem,
): readonly WorkflowItem[] {
  if (
    (item.toolFamily !== "read" && item.toolFamily !== "edit") ||
    !activityTarget(item)
  ) {
    return [...children, item];
  }
  const matchingIndex = children.findIndex(
    (candidate) =>
      candidate.toolFamily === item.toolFamily &&
      activityTarget(candidate) === activityTarget(item),
  );
  if (matchingIndex < 0) {
    return [...children, item];
  }
  return children.map((candidate, index) =>
    index === matchingIndex
      ? {
          ...item,
          outputContent: selectCoalescedOutputContent(candidate, item),
          itemId: candidate.itemId,
          sequence: candidate.sequence,
          startedAt: candidate.startedAt,
        }
      : candidate,
  );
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

function createSegment(item: WorkflowItem): ToolActivitySegment {
  const key = `segment:${item.itemId}`;
  return {
    key,
    reasoning: item.kind === "reasoning" || item.kind === "plan" ? item : null,
    children: [],
    familyLabels: [],
    isActive: item.status === "active",
  };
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

function deriveFamilyLabels(
  previousChildren: readonly WorkflowItem[],
  newItem: WorkflowItem,
): readonly string[] {
  const labels = [...new Set(previousChildren.map(getItemFamilyLabel))];
  const newLabel = getItemFamilyLabel(newItem);
  if (!labels.includes(newLabel)) {
    labels.push(newLabel);
  }
  return labels;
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
  if (segment.delegations) {
    const counts = { failed: 0, interrupted: 0, working: 0, completed: 0, unknown: 0 };
    for (const delegation of segment.delegations) counts[delegation.status] += 1;
    return [
      "Subagents",
      counts.failed && `${counts.failed} failed`,
      counts.interrupted && `${counts.interrupted} interrupted`,
      counts.working && `${counts.working} working`,
      counts.completed && `${counts.completed} done`,
      counts.unknown && `${counts.unknown} unreported`,
    ].filter(Boolean).join(" · ");
  }
  if (segment.isActive) {
    const activeTool = segment.children.find(
      (item) => item.status === "active" && isToolItem(item),
    );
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
  const lastActivity = [...segments]
    .reverse()
    .find((segment) => segment.delegations || segment.children.some(isActiveToolItem));
  const activeSegment = lastActivity?.delegations ? undefined : lastActivity;
  const currentSegments = collectCurrentTraceSegments(segments);
  // A permission request has its own history row, while its original tool
  // remains active until the tool's canonical completion event arrives.
  const traceSegments =
    activeSegment && !currentSegments.includes(activeSegment)
      ? [activeSegment, ...currentSegments]
      : currentSegments;
  const children = traceSegments.flatMap((segment) =>
    segment.children.filter((item) => isToolItem(item) || isRequestItem(item)),
  );
  const pendingRequests = [...segments]
    .reverse()
    .flatMap((segment) => segment.children)
    .filter((item) => isRequestItem(item) && item.request?.state === "pending");
  const pendingRequest =
    pendingRequests.find((item) => item.kind === "approval_request") ??
    pendingRequests[0];
  const consumedSegmentKeys = traceSegments.map((segment) => segment.key);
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
  const reasoningTitle = latestReasoningTitle(segments);

  if (activeSegment) {
    return {
      state: "tool",
      title: buildSegmentTitle(activeSegment),
      children,
      consumedSegmentKeys: traceSegments.map((segment) => segment.key),
    };
  }

  if (reasoningTitle) {
    return {
      state: "thinking",
      title: reasoningTitle,
      children,
      consumedSegmentKeys: traceSegments.map((segment) => segment.key),
    };
  }

  return {
    state: "thinking",
    title: "Thinking",
    children,
    consumedSegmentKeys,
  };
}

function collectCurrentTraceSegments(
  segments: readonly ToolActivitySegment[],
): readonly ToolActivitySegment[] {
  const current: ToolActivitySegment[] = [];
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index]!;
    if (segment.delegations) break;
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

function latestReasoningTitle(
  segments: readonly ToolActivitySegment[],
): string | null {
  for (const segment of [...segments].reverse()) {
    const reasoning =
      segment.reasoning ??
      segment.children.find((item) => item.kind === "reasoning");
    if (reasoning) return visibleReasoningTitle(reasoning, false);
    if (
      segment.children.some(
        (item) =>
          item.kind === "commentary" ||
          HARD_BOUNDARY_KINDS.has(item.kind) ||
          isRequestItem(item),
      )
    )
      break;
  }
  return null;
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
