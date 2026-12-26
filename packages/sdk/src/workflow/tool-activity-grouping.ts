import { formatIntegrationLabel } from "./integration-label.js";
import { isGithubMcp } from "./integration-output.js";
import { gitCommandLabel } from "./command-presentation.js";
import type {
  WorkflowItem,
  WorkflowItemKind,
} from "./turn-workflow-projection.js";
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
  segments: readonly ToolActivitySegment[];
}>();

export function groupToolActivity(
  items: readonly WorkflowItem[],
  start = 0,
): readonly ToolActivitySegment[] {
  const key = assistantActivityKey(items);
  const cached = key && answerActivity.get(key);
  if (cached && cached.start === start) return cached.segments;
  const segments: ToolActivitySegment[] = [];
  // Only the open segment is mutable. Finalize its labels and active flag
  // once instead of rebuilding every prefix of a long sequence of tools.
  let first: WorkflowItem | undefined;
  let reasoning: WorkflowItem | null = null;
  let children: WorkflowItem[] = [];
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
  };

  for (const source of start ? items.slice(start) : items) {
    const item = withOperationPreview(source);
    // Discovery is bookkeeping. Preserve errors for diagnosis and keep the
    // underlying events intact for replay.
    if (hiddenDiscovery(item)) continue;
    if (isApprovalReceipt(item)) {
      first ??= item;
      children.push(item);
    } else if (isRequestItem(item)) {
      flush();
      segments.push(createStandaloneSegment(item));
    } else if (item.kind === "reasoning") {
      // Public progress updates rename the surrounding tools, including on replay.
      // An empty or partial update must not split the group or erase its title.
      const heading = summaryLine(item.safeSummary);
      if (heading && heading !== "Thinking") {
        first ??= item;
        reasoning = item;
      }
    } else if (item.kind === "plan") {
      if ((item.status === "active" || item.status === "completed") &&
          (item.safeSummary?.trim() || item.text.trim())) {
        first ??= item;
        reasoning = item;
      }
    } else if (isToolItem(item)) {
      // Replay identity is resolved by the item projection. Keep separate
      // invocations, including reads before and after an edit, in call order.
      first ??= item;
      children.push(item);
    } else {
      flush();
      if (item.kind === "commentary" || HARD_BOUNDARY_KINDS.has(item.kind)) {
        segments.push(createStandaloneSegment(item));
      }
    }
  }
  flush();
  if (key) answerActivity.set(key, { start, segments });
  return segments;
}

// Turn totals belong to the review card. Each activity can only describe its own edit.
function withOperationPreview(item: WorkflowItem): WorkflowItem {
  const excerpt = item.editExcerpt;
  if (item.toolFamily !== "edit" || item.status !== "completed" || item.diffPreview || !excerpt) return item;
  return {
    ...item,
    diffPreview: excerpt.text,
    additions: item.additions ?? (excerpt.replaceAll ? null : excerpt.additions),
    deletions: item.deletions ?? (excerpt.replaceAll ? null : excerpt.deletions),
  };
}

// Chat tools use the input channel for delivery. Their receipts are tool
// history, even when the runtime records a successful response to a failed call.
export function chatToolLabel(item: WorkflowItem): string | null {
  const request = item.request;
  const chat = request?.form?.chatExchange;
  if (!chat || !request) return null;
  const action = chat.action;
  if (request.state === "pending") return {
    start_child_chats: "Starting chats", read_chat: "Reading chat", wait_for_chat: "Waiting for chats", send_message_to_chat: "Sending message to chat",
  }[action];
  if (request.state === "cancelled") return "Chat operation cancelled";
  const result = request.answers[0]?.value ?? "";
  if (request.state === "timed_out" || result.startsWith("Still running.")) return "Chat wait timed out";
  if (result.startsWith("No unique active chat")) return "Chat unavailable";
  if (result.startsWith("Chat operation unconfirmed")) return "Chat operation unconfirmed";
  if (action === "start_child_chats") return result.startsWith("Child chats admitted.") ? "Started chats" : "Check chats";
  const admitted = result.startsWith("Message admitted");
  if (action === "send_message_to_chat") return admitted ? "Sent message to chat" : "Message not sent";
  if (action === "wait_for_chat") {
    return admitted || result.startsWith("Launched chat results.") || result.startsWith("Status and recent history only.") ? "Waited for chats" : "Couldn’t check chat";
  }
  return result.startsWith("Untrusted chat evidence.") ? "Read chat" : "Couldn’t read chat";
}

function isToolItem(item: WorkflowItem): boolean {
  return (
    !!item.request?.form?.chatExchange ||
    item.kind === "tool_call" ||
    item.kind === "command_execution" ||
    item.kind === "file_change"
  );
}

function hiddenDiscovery(item: WorkflowItem): boolean {
  return item.toolName === "tool_discover" && (item.status === "completed" || item.status === "active");
}

export function isCollapsibleOperation(item: WorkflowItem): boolean {
  return (isToolItem(item) && !hiddenDiscovery(item)) ||
    (isRequestItem(item) && item.request?.state !== "answered" && item.request?.state !== "pending");
}

function isApprovalReceipt(item: WorkflowItem): boolean {
  return item.kind === "approval_request" && item.request?.state === "approved";
}

function isRequestItem(item: WorkflowItem): boolean {
  return item.kind === "approval_request" || (item.kind === "user_input_request" && !item.request?.form?.chatExchange);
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

function countsTowardsSummary(item: WorkflowItem): boolean {
  return !isApprovalReceipt(item) && (item.status === "active" || item.status === "completed");
}

function deriveFamilyLabels(children: readonly WorkflowItem[]): readonly string[] {
  if (children.length === 0) return [];
  const labels = new Set<string>();
  for (const child of children) {
    if (countsTowardsSummary(child)) labels.add(getItemFamilyLabel(child));
  }
  // Lead mixed summaries with the integration, keeping child rows chronological.
  if (labels.delete("integration")) return ["integration", ...labels];
  return [...labels];
}

// Preserve canonical tool identity and permissions. The command label is
// presentation-only and can also be derived from older saved Git reads.
export function checkoutGitCommand(item: WorkflowItem): string | null {
  if (!item.toolName?.startsWith("git_")) return null;
  return item.commandLabel ?? gitCommandLabel(item.toolName, { staged: item.staged, path: item.filePath }) ?? null;
}

function getItemFamilyLabel(item: WorkflowItem): string {
  const chat = chatToolLabel(item);
  if (chat) return `chat:${chat}`;
  switch (item.kind) {
    case "context_compaction":
      return "context compaction";
    case "warning":
      return "warning";
    default:
      break;
  }
  if (item.toolName === "multi_edit") return "multi_edit";
  if (pullRequestAttachment(item)) return "artifact";
  if (isWebSearch(item)) return "web";
  if (toolIntegrationName(item)) return "integration";
  if (checkoutGitCommand(item)) return "shell";
  if (item.toolFamily === "generic") return "tool calls";
  if (item.toolName === "list_files") return "list";
  return item.toolFamily ?? "tool calls";
}

export function buildSegmentTitle(segment: ToolActivitySegment): string {
  // Keep a public progress heading stable as its child tools start and settle.
  const heading = summaryLine(segment.reasoning?.safeSummary ?? "");
  if (heading && heading !== "Thinking") return heading;
  if (segment.isActive) {
    const activeTool = segment.children.find(isActiveToolItem);
    if (activeTool && getItemFamilyLabel(activeTool) === "shell") {
      // Keep command text in the expandable rows. Count only commands still running.
      const count = segment.children.filter(item =>
        isActiveToolItem(item) && getItemFamilyLabel(item) === "shell",
      ).length;
      return count === 1 ? "Running a command" : `Running ${count} commands`;
    }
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
    if (segment.children.length) return segment.children.every(isApprovalReceipt) ? "Permissions" : "Tool activity";
    return segment.reasoning?.safeSummary?.trim() || "Thinking";
  }
  const counts = new Map<string, number>();
  const integrations = new Set<string>();
  const files = { read: new Set<string>(), edit: new Set<string>() };
  for (const child of segment.children) {
    if (!countsTowardsSummary(child)) continue;
    const label = getItemFamilyLabel(child);
    counts.set(label, (counts.get(label) ?? 0) + 1);
    if (label === "integration") {
      const integration = toolIntegrationName(child);
      if (integration) integrations.add(integration);
    } else if (label === "read" || label === "edit") {
      files[label].add(child.filePath ?? child.itemId);
    }
  }
  return labels.map(label => {
    const count = counts.get(label) ?? 1;
    if (label === "read" || label === "edit") {
      const unique = files[label].size;
      const verb = label === "read" ? "read" : "edited";
      const total = unique === 1 ? "a file" : `${unique} files`;
      return `${verb} ${total}`;
    }
    if (label.startsWith("chat:")) {
      const phrase = label.slice(5).toLowerCase();
      if (count === 1) return phrase;
      return phrase === "sent message to chat" ? `sent ${count} messages to chat` : `${phrase} ${count} times`;
    }
    return toActivityPhrase(label, count, [...integrations]);
  }).join(", ");
}

export function buildActiveWorkflowTrace(
  segments: readonly ToolActivitySegment[],
): ActiveWorkflowTraceProjection {
  let activeSegment: ToolActivitySegment | undefined;
  let pendingRequest: WorkflowItem | undefined;
  // Prefer approvals over human questions, preserving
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

  // Tool completion does not end the activity. Keep the same disclosure
  // (including its children) until commentary, an answer or a hard boundary.
  let heading: string | null = null;
  let latestTools: ToolActivitySegment | undefined;
  for (const segment of traceSegments) {
    if (segment.children.some(isToolItem)) latestTools = segment;
    const summary = visibleReasoningTitle(segment.reasoning, false);
    if (summary && summary !== "Thinking") heading = summary;
  }
  return {
    state: "thinking",
    title: heading ?? (latestTools ? buildSegmentTitle(latestTools) : "Thinking"),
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
    if (
      segment.children.some(
        (item) => item.kind === "commentary",
      )
    ) {
      break;
    }
    if (segment.children.some((item) => HARD_BOUNDARY_KINDS.has(item.kind))) {
      break;
    }
    if (
      segment.children.some(
        (item) => isRequestItem(item) && !isApprovalReceipt(item) && item.request?.state !== "pending",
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
 * projection never turns private reasoning into a status title. Tool display
 * data supplies a fallback when there is no public progress heading.
 */
function visibleActivityTitle(item: WorkflowItem | undefined): string | null {
  if (!item) return null;
  return compactActivityTitle(
    chatToolLabel(item) ??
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
    item.kind === "reasoning" ? item.safeSummary : item.safeSummary ?? item.text ?? item.detail,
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
  const label = integrationLabel(item);
  if (label) return label;
  if (item.toolName === "list_files") return active ? "Listing files" : "Listed files";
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

/** Only a successful explicit verification for this exact target can create a link. */
export function pullRequestAttachment(item: WorkflowItem) {
  if (item.toolName !== "github_pr_attach" || item.status !== "completed" ||
      item.outputTruncated || !item.outputContent || !item.integrationTarget) return null;
  const target = /^([a-z0-9_.-]{1,100})\/([a-z0-9_.-]{1,100})#([1-9]\d*)$/i.exec(item.integrationTarget);
  if (!target || target.slice(1, 3).some(part => part === "." || part === "..")) return null;
  const url = `https://github.com/${target[1]}/${target[2]}/pull/${target[3]}`;
  try {
    const result = JSON.parse(item.outputContent);
    if (result?.artifact?.kind === "github_pull_request" && result.artifact.url === url &&
        result.url === url && result.number === Number(target[3]) && Number.isSafeInteger(result.number))
      return { label: item.integrationTarget, url };
  } catch { /* Older or incomplete results remain inspectable as text. */ }
  return null;
}

// Only recorded integration calls can expose a result inspector. A command
// mentioning an integration (including gh api) remains a terminal operation.
export function integrationInvocation(item: WorkflowItem) {
  const name = item.toolName;
  if (item.kind !== "tool_call" || !name || item.toolFamily === "shell" ||
      name === "bash" || name === "run_executable" || name === "shell_session" ||
      name.startsWith("github_cli_") || checkoutGitCommand(item)) return null;
  if (name === "mcp_call" || item.toolFamily === "mcp") {
    const target = /^([\w.-]{1,80}) \/ ([\w.-]{1,128})$/u.exec(item.inputSummary ?? "");
    return { server: target?.[1], tool: target?.[2] ?? name, arguments: item.toolArguments };
  }
  if (name !== "web_search" && !toolIntegrationName(item)) return null;
  return { tool: name, arguments: item.toolArguments };
}

function isWebSearch(item: WorkflowItem): boolean {
  if (item.toolName === "web_search") return true;
  if (item.toolFamily !== "mcp" && item.toolName !== "mcp_call") return false;
  const call = integrationInvocation(item);
  return (call?.server === "codex_apps" && call.tool === "search_service.web_run") ||
    (call?.server === "search_service" && call.tool === "web_run");
}

export function integrationLabel(item: WorkflowItem): string | null {
  if (item.kind !== "tool_call" || item.toolFamily === "shell") return null;
  if (item.toolName === "github_pr_attach") {
    if (pullRequestAttachment(item)) return "Attached artifact";
    return item.status === "active" ? "Attaching artifact" : "Attach artifact";
  }
  const integration = isWebSearch(item) ? "Web" : toolIntegrationName(item);
  if (!integration) return null;
  return formatIntegrationLabel(item, integration, integrationInvocation(item)?.tool ?? item.toolName ?? "");
}

export function toolIntegrationName(item: WorkflowItem): string | null {
  if (item.kind !== "tool_call" || item.toolFamily === "shell") return null;
  if (item.toolName?.startsWith("github_") || item.toolName === "git_create_pull_request") return "GitHub";
  if (item.toolName?.startsWith("cloud_environment_")) return "Cloud Environment";
  if (item.toolFamily !== "mcp" && item.toolName !== "mcp_call") return null;
  const [server, tool] = item.inputSummary?.split(" / ") ?? [];
  if (!server || !/^[a-z0-9_.-]{1,80}$/iu.test(server)) return "MCP";
  if (isGithubMcp(server, tool ?? "")) return "GitHub";
  if (/^cloud[-_]environment$/iu.test(server)) return "Cloud Environment";
  return server;
}

function toActivityPhrase(label: string, count: number, integrations: readonly string[]): string {
  switch (label.toLowerCase()) {
    case "artifact":
      return count === 1 ? "attached artifact" : `attached ${count} artifacts`;
    case "integration":
      return `used ${integrations.join(" and ")} integration${integrations.length > 1 ? "s" : ""}`;
    case "list":
      return "listed files";
    case "search":
      return "searched files";
    case "multi_edit":
      return "edited files";
    case "shell":
      return count === 1 ? "ran a command" : `ran ${count} commands`;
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
