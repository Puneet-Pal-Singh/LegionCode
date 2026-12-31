import {
  ShieldCheck, Anchor, Archive, ArrowRightLeft, Bell, BookOpenText, Bot, CircleUserRound, Cloud, Cpu,
  Monitor, Files, HardDrive, GitBranch, Globe, Keyboard, MessageSquareText, Palette, PlugZap, Settings2, Sparkles, Terminal,
} from "lucide-react";
import type { DevicePreferences } from "./devicePreferences.js";
import type { ComposerPreferences } from "../conversation/composerPreferences.js";
import type { SidebarView } from "../navigation/sidebarViewPreference.js";

export const sections = {
  general: { title: "General", icon: Settings2, terms: "sidebar projects order confirmations" },
  appearance: { title: "Appearance", icon: Palette, terms: "theme typography display accessibility" },
  chat: { title: "Chat", icon: MessageSquareText, terms: "conversation message input composer new threads default model reasoning permissions proactive delegation subagents workers share parent history privacy consent" },
  notifications: { title: "Notifications", icon: Bell, terms: "alerts toast" },
  shortcuts: { title: "Shortcuts", icon: Keyboard, terms: "keyboard keybindings hotkeys slash commands /skill: $" },
  storage: { title: "Storage", icon: HardDrive, terms: "disk home folders cache cleanup worktrees exports artifacts visualizations" },
  files: { title: "Files & diffs", icon: Files, terms: "review changes preview source code" },
  git: { title: "Git & worktrees", icon: GitBranch, terms: "repository source control branch commits checkout linked worktree pull request current cloud project name starting branch package.json scripts project commands" },
  terminal: { title: "Terminal", icon: Terminal, terms: "shell console local command execution permissions plan build" },
  browser: { title: "Browser", icon: Globe, terms: "search provider engine viewport zoom" },
  mcp: { title: "MCP servers", icon: PlugZap, terms: "model context protocol tools import stdio http server connections environment variables headers" },
  skills: { title: "Skills", icon: BookOpenText, terms: "agent skill.md instructions $ mention alias project personal installed plugins import slash commands /skill: cloud environment runtime desktop onboarding setup" },
  hooks: {
    title: "Hooks",
    icon: Anchor,
    terms: "audit events activity workspace observers entire.com git checkpoints tools approvals permissions compaction prompts session start stop",
  },
  connect: { title: "Providers", icon: Cpu, terms: "connect disconnect api keys credentials BYOK LegionCode OpenAI Claude Anthropic Google Gemini OpenRouter" },
  handoffs: { title: "Handoffs", icon: ArrowRightLeft, terms: "harness context handover continue history codex claude opencode antigravity transfer" },
  agents: { title: "Coding agents", icon: Bot, terms: "codex claude code opencode gemini antigravity harness CLI ACP subscription connections executable binary path config.toml sign in CODEX_HOME environment variables launch arguments" },
  models: { title: "Models", icon: Sparkles, terms: "visibility show hide favorites picker composer capability tool calling vision image input reasoning structured output context tokens" },
  archived: { title: "Archived chats", icon: Archive, terms: "history restore unarchive delete" },
  computer: { title: "Cloud computer", icon: Monitor, terms: "hosted sandbox tools software capabilities connection status server protocol storage linux" },
  cloud: { title: "LegionCode Cloud", icon: Cloud, terms: "projects personal vault legioncode cloud environments configuration install scripts secrets variables" },
  account: { title: "Account", icon: CircleUserRound, terms: "cloud access profile name email avatar link unlink sign-in methods sign in sign out log out logout github google" },
  privacy: { title: "Privacy", icon: ShieldCheck, terms: "telemetry analytics data sharing" },
};

export type SettingsSection = keyof typeof sections;
export const navigation: { title: string; items: SettingsSection[] }[] = [
  { title: "Preferences", items: ["general", "account", "privacy", "appearance", "chat", "notifications", "shortcuts"] },
  { title: "Workspace", items: ["cloud", "computer", "files", "git", "storage", "terminal", "browser", "archived"] },
  { title: "Connections", items: ["connect", "models", "agents", "handoffs", "mcp", "skills", "hooks"] },
];

export type PreferenceValues = Omit<DevicePreferences, "newChatAgent"> & ComposerPreferences & { sidebarView: SidebarView };
export type PreferenceId = keyof PreferenceValues;
type Field<K extends PreferenceId> = {
  id: K;
  label: string;
  description: string;
  desktop?: boolean;
  web?: boolean;
} & (PreferenceValues[K] extends boolean
  ? { options?: never }
  : { options: Record<Extract<PreferenceValues[K], string>, string> });

export type PreferenceField = { [K in PreferenceId]: Field<K> }[PreferenceId];
export function availablePreference(field: PreferenceField, desktop: boolean) {
  return desktop ? !field.web : !field.desktop;
}

export type PreferenceGroup = {
  title: string;
  section: SettingsSection;
  rows: PreferenceField[];
};
const sizes = { "12": "12 px", "13": "13 px", "14": "14 px", "15": "15 px", "16": "16 px" };
const codeSizes = { default: "Default", "11": "11 px", ...sizes };

export const composerGroup = {
  section: "chat", title: "Composer", rows: [
    { id: "plainTextComposer", label: "Plain text composer", description: "Turn off to preview Markdown below your draft." },
    { id: "showContextWindowUsage", label: "Show context usage", description: "See how close the current chat is to its context limit." },
    { id: "sendShortcut", label: "Send message", description: "Choose when Enter sends a prompt or inserts a new line.",
      options: { enter: "Enter", modifier_enter: typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘ Enter" : "Ctrl + Enter" } },
    { id: "followUpBehavior", label: "Follow-up behavior", description: "Queue follow-ups while LegionCode runs or steer the current run.",
      options: { queue: "Queue", steer: "Steer" } },
  ],
} satisfies PreferenceGroup;

export const groups: PreferenceGroup[] = [
  { section: "handoffs", title: "Agent handoffs", rows: [
    { id: "preferredHarness", label: "Preferred agent", description: "List this agent first when available. You still choose the account and model.",
      options: { none: "Default order", codex: "Codex", claude: "Claude Code", opencode: "OpenCode", antigravity: "Antigravity" } },
    { id: "handoffHistory", label: "Conversation history", description: "Choose the starting context for a handoff. You can review it before sending.",
      options: { none: "New request only", recent: "Last four entries", history: "First request and recent history" } },
    { id: "handoffBudget", label: "History limit", description: "Limit quoted history in UTF-8 bytes. Your new request takes priority.",
      options: { "4000": "4 KB", "8000": "8 KB", "16000": "16 KB", "24000": "24 KB" } },
    { id: "handoffActivity", label: "Include work summaries", description: "Include completed turn status and changed file names. Command output and attachments stay out." },
  ] },
  { section: "git", title: "Commits", rows: [
    { id: "commitAllChanges", desktop: true, label: "Include all saved changes", description: "Select all files from the chosen turn in new commits. Turn off to pick files individually." },
    { id: "confirmUnstaged", web: true, label: "Confirm before staging all changes", description: "Ask again before committing with Include unstaged turned on." },
    { id: "branchPrefix", web: true, label: "New branch prefix", description: "Add a prefix to suggested branch names when pushing from the default branch.",
      options: { feat: "feat/", fix: "fix/", chore: "chore/", none: "No prefix" } },
  ] },
  { section: "git", title: "Pull requests", rows: [
    { id: "pullRequestBase", desktop: true, label: "Default base branch", description: "Pre-fill the target branch for new draft pull requests. You can edit it before publishing.",
      options: { main: "main", master: "master", dev: "dev", develop: "develop" } },
    { id: "useCommitTitle", label: "Use commit summary as title", description: "Start the title with the first line of the commit message." },
    { id: "pullRequestTemplate", label: "Description template", description: "Choose a starting point for the description. You can edit it before publishing.",
      options: { default: "App default", summary: "Summary", blank: "Blank" } },
  ] },
  { section: "git", title: "Worktrees", rows: [
    { id: "projectPicker", desktop: true, label: "Project picker", description: "Choose what opens from the composer when the repository supports linked worktrees.",
      options: { worktrees: "Linked worktrees", folder: "Folder picker" } },
    { id: "worktreeOrder", desktop: true, label: "Worktree order", description: "Sort worktrees with saved access by branch or folder name.",
      options: { default: "Repository order", branch: "Branch name", folder: "Folder name" } },
    { id: "worktreeLabel", desktop: true, label: "Primary label", description: "Show the folder or branch first in the worktree picker. Search matches both.",
      options: { folder: "Folder name", branch: "Branch name" } },
    { id: "showDetachedWorktrees", desktop: true, label: "Show detached worktrees", description: "Include worktrees checked out at a commit without a branch." },
    { id: "confirmWorktreeSwitch", desktop: true, label: "Confirm worktree switch", description: "Review the folder and branch before switching from the worktree picker." },
  ] },
  { section: "git", title: "Repository defaults", rows: [
    { id: "cloudPackageManager", label: "Package manager", description: "Format project commands for copying or inserting in drafts. Auto uses packageManager in package.json or npm when unspecified.",
      options: { auto: "Auto", npm: "npm", pnpm: "pnpm", yarn: "Yarn", bun: "Bun" } },
    { id: "repositoryScope", label: "Repository filter", description: "Choose which GitHub repositories appear in the project and cloud draft pickers.",
      options: { all: "All accessible", owner: "Owned by me", member: "Member access" } },
    { id: "repositorySort", label: "Repository order", description: "Choose how GitHub sorts repositories in both pickers.",
      options: { updated: "Last updated", pushed: "Last push", created: "Newest first", full_name: "Name" } },
    { id: "requireBranchChoice", label: "Choose a starting branch", description: "Require a branch when adding a project or a branch or commit when inserting a file. Otherwise use the repository default." },
  ] },
  { section: "chat", title: "Cloud drafts", rows: [
    { id: "cloudDraftHistory", label: "Starting context", description: "Choose how much chat history to include when opening a cloud draft. You can change it before sending.",
      options: { inherit: "Use handoff settings", none: "New request only", recent: "Last four entries", history: "First request and recent history" } },
    { id: "reviewCloudDraft", label: "Review before sending", description: "Show the model, request, inserted code and included history before you send a cloud draft." },
    { id: "cloudFilePicker", label: "Show GitHub file picker", description: "Offer to insert files into cloud drafts. Hiding the picker leaves GitHub permissions unchanged." },
    { id: "cloudProjectFiles", label: "Start in the current project", description: "Preselect the project in the GitHub file picker when it appears in the results. Use its starting branch unless a branch prompt is required." },
  ] },
  { section: "general", title: "Startup", rows: [
    { id: "startupPlacement", desktop: true, label: "Open on launch", description: "Choose the workspace view for the next launch. Switching views keeps your local and cloud drafts separate.",
      options: { local: "Local", cloud: "Cloud", last: "Last used" } },
  ] },
  { section: "general", title: "Sidebar", rows: [
    { id: "sidebarView", label: "Sidebar view", description: "Group chats by project or by what needs your attention.",
      options: { projects: "Projects", activity: "Activity" } },
    { id: "projectOrder", label: "Project order", description: "Sort projects by name or the latest chat update.",
      options: { name: "Name", recent: "Recent activity" } },
    { id: "chatOrder", label: "Chat order", description: "Order chats within each project. Pinned chats keep their place.",
      options: { recent: "Recently updated", oldest: "Oldest update", name: "Name" } },
    { id: "groupSize", label: "Chats per group", description: "How many chats to show before “Show more”.",
      options: { "3": "3", "5": "5", "10": "10", "20": "20" } },
    { id: "compactRows", label: "Compact activity rows", description: "Use one line in Activity too. Projects always uses one line." },
  ] },
  { section: "general", title: "Confirmations", rows: [
    { id: "confirmArchive", label: "Confirm before archiving", description: "Ask before moving a chat to Archived chats." },
    { id: "confirmUnpin", label: "Confirm before unpinning", description: "Ask before removing a chat from Pinned." },
  ] },
  { section: "appearance", title: "Theme", rows: [
    { id: "theme", label: "Workspace theme", description: "Choose a dark palette for this device.",
      options: { dark: "Dark", graphite: "Graphite", midnight: "Midnight" } },
    { id: "reduceMotion", label: "Reduce motion", description: "Limit animations even when system motion effects are on." },
  ] },
  { section: "appearance", title: "Typography", rows: [
    { id: "interfaceSize", label: "Interface size", description: "Scale text and spacing throughout the workspace.", options: sizes },
    { id: "codeSize", label: "Code size", description: "Set the text size for files, diffs and code blocks.", options: codeSizes },
    { id: "codeFont", label: "Code font", description: "Use a monospace font installed on this device.",
      options: { default: "Default", menlo: "Menlo", monaco: "Monaco", consolas: "Consolas" } },
  ] },
  composerGroup,
  { section: "chat", title: "Native agents", rows: [
    { id: "proactiveDelegation", label: "Proactive delegation", description: "Let the native agent assign work to subagents without an explicit request when available. Existing permissions and approvals still apply." },
    { id: "shareParentHistory", label: "Share recent history with workers", description: "Allow new local and hosted workers to request excerpts of your messages and assistant replies, plus completed tool call counts, from up to four prior turns in the same chat. Each excerpt is limited to 320 characters, with 4 KiB total. Off by default. This does not enable proactive delegation or sharing with named chats." },
  ] },
  { section: "chat", title: "Conversation", rows: [
    { id: "spellcheck", label: "Spell check", description: "Underline misspelled words while composing messages." },
    { id: "chatWidth", label: "Chat width", description: "Set the reading width for messages and the composer.",
      options: { focused: "Focused", standard: "Standard", wide: "Wide", full: "Full width" } },
    { id: "wrapCode", label: "Wrap code blocks", description: "Break long lines in messages to fit the chat." },
    { id: "showTimeMarkers", label: "Time markers", description: "Show date and time separators between messages." },
    { id: "expandWorkflow", label: "Expand finished activity", description: "Show tool activity after a task ends. You can still collapse individual turns." },
    { id: "showChangedFiles", label: "Changed files", description: "List files below replies. All changes remain available in review." },
  ] },
  { section: "notifications", title: "Delivery", rows: [
    { id: "inAppAlerts", label: "In-app notifications", description: "Show a banner for other chats while you’re using LegionCode." },
    { id: "systemAlerts", label: "System notifications", description: "Send alerts while LegionCode is open in the background. Chat names stay private." },
  ] },
  { section: "notifications", title: "Notify me when", rows: [
    { id: "alertAttention", label: "A task needs attention", description: "An agent is waiting for an answer or approval." },
    { id: "alertCompleted", label: "A task finishes", description: "A chat has a completed result." },
    { id: "alertFailed", label: "A task fails", description: "A chat needs a retry or a closer look." },
  ] },
  { section: "files", title: "Code review", rows: [
    { id: "diffLayout", label: "Diff layout", description: "Read edits in one column or compare old and new code side by side.",
      options: { stacked: "Unified", split: "Side by side" } },
    { id: "diffColors", label: "Diff colors", description: "Blue and orange distinguish changes without relying on red and green.",
      options: { classic: "Green / red", accessible: "Blue / orange" } },
    { id: "ignoreWhitespace", desktop: true, label: "Hide whitespace changes", description: "Ignore whitespace-only edits by default in desktop review." },
    { id: "hideTests", desktop: true, label: "Hide test files", description: "Start desktop reviews with test files filtered out." },
  ] },
  { section: "files", title: "File viewer", rows: [
    { id: "diffWrap", label: "Wrap lines", description: "Fit long lines to the width of file previews and diffs." },
    { id: "richMarkdown", label: "Preview Markdown", description: "Open Markdown files as formatted documents. Switch to source in the file toolbar." },
  ] },
  { section: "terminal", title: "Terminal display", rows: [
    { id: "terminalSize", label: "Font size", description: "Adjust the text size in terminal panes.", options: { "11": "11 px", ...sizes, "18": "18 px" } },
    { id: "cursorStyle", label: "Cursor shape", description: "Choose how the insertion point looks.",
      options: { block: "Block", bar: "Bar", underline: "Underline" } },
    { id: "cursorBlink", label: "Blink cursor", description: "Blink the cursor when the terminal has focus." },
    { id: "scrollback", label: "Scrollback", description: "Lines kept above the screen in new terminals.",
      options: { "1000": "1,000", "5000": "5,000", "10000": "10,000", "20000": "20,000" } },
  ] },
];
