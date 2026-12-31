import { DEFAULT_PRODUCT_MODE } from "@repo/shared-types";
import { z } from "zod";
import { resetComposerPreferences } from "../conversation/composerPreferences.js";
import { resetSidebarView } from "../navigation/sidebarViewPreference.js";
import { resetCloudAgentPreferences } from "./cloudAgentPreferences.js";
import { preferenceStore } from "./preferenceStore.js";

// Decode fields independently so a removed option doesn't discard other choices.
const schema = z.object({
  newChatAgent: z.object({
    harnessId: z.enum(["codex", "opencode", "claude", "antigravity"]),
    modelId: z.string().trim().min(1).max(256),
    effort: z.string().trim().min(1).max(40).optional(),
  }).nullable().catch(null),
  proactiveDelegation: z.boolean().catch(false),
  shareParentHistory: z.boolean().catch(false),
  newChatPermissions: z.enum(["default", "ask_always", "auto_for_safe"]).catch("default"),
  claudeLocalEnabled: z.boolean().catch(true),
  antigravityLocalEnabled: z.boolean().catch(true),
  claudeLocalModel: z.string().trim().max(256).catch(""),
  antigravityLocalModel: z.string().trim().max(256).catch(""),
  handoffHistory: z.enum(["none", "recent", "history"]).catch("history"),
  handoffBudget: z.enum(["4000", "8000", "16000", "24000"]).catch("16000"),
  handoffActivity: z.boolean().catch(false),
  cloudDraftHistory: z.enum(["inherit", "none", "recent", "history"]).catch("inherit"),
  reviewCloudDraft: z.boolean().catch(false),
  cloudPackageManager: z.enum(["auto", "npm", "pnpm", "yarn", "bun"]).catch("auto"),
  cloudProjectFiles: z.boolean().catch(true),
  cloudFilePicker: z.boolean().catch(true),
  preferredHarness: z.enum(["none", "codex", "claude", "opencode", "antigravity"]).catch("none"),
  repositoryScope: z.enum(["all", "owner", "member"]).catch("all"),
  repositorySort: z.enum(["updated", "pushed", "created", "full_name"]).catch("updated"),
  requireBranchChoice: z.boolean().catch(false),
  startupPlacement: z.enum(["local", "cloud", "last"]).catch("local"),
  lastPlacement: z.enum(["local", "cloud"]).catch("local"),
  projectPicker: z.enum(["worktrees", "folder"]).catch("worktrees"),
  worktreeLabel: z.enum(["folder", "branch"]).catch("folder"),
  confirmWorktreeSwitch: z.boolean().catch(false),
  pullRequestTemplate: z.enum(["default", "summary", "blank"]).catch("default"),
  branchPrefix: z.enum(["feat", "fix", "chore", "none"]).catch("feat"),
  confirmUnstaged: z.boolean().catch(false),
  worktreeOrder: z.enum(["default", "branch", "folder"]).catch("default"),
  showDetachedWorktrees: z.boolean().catch(true),
  commitAllChanges: z.boolean().catch(true),
  pullRequestBase: z.enum(["main", "master", "dev", "develop"]).catch("main"),
  useCommitTitle: z.boolean().catch(true),
  projectOrder: z.enum(["name", "recent"]).catch("name"),
  chatOrder: z.enum(["recent", "name", "oldest"]).catch("recent"),
  groupSize: z.enum(["3", "5", "10", "20"]).catch("5"),
  compactRows: z.boolean().catch(false),
  confirmArchive: z.boolean().catch(true),
  confirmUnpin: z.boolean().catch(false),
  inAppAlerts: z.boolean().catch(false),
  systemAlerts: z.boolean().catch(false),
  alertAttention: z.boolean().catch(true),
  alertCompleted: z.boolean().catch(true),
  alertFailed: z.boolean().catch(true),
  theme: z.enum(["dark", "graphite", "midnight"]).catch("dark"),
  interfaceSize: z.enum(["12", "13", "14", "15", "16"]).catch("13"),
  codeSize: z.enum(["default", "11", "12", "13", "14", "15", "16"]).catch("default"),
  codeFont: z.enum(["default", "menlo", "consolas", "monaco"]).catch("default"),
  reduceMotion: z.boolean().catch(false),
  chatWidth: z.enum(["focused", "standard", "wide", "full"]).catch("standard"),
  wrapCode: z.boolean().catch(false),
  spellcheck: z.boolean().catch(true),
  expandWorkflow: z.boolean().catch(false),
  showChangedFiles: z.boolean().catch(true),
  showTimeMarkers: z.boolean().catch(true),
  diffLayout: z.enum(["stacked", "split"]).catch("stacked"),
  diffWrap: z.boolean().catch(true),
  richMarkdown: z.boolean().catch(true),
  diffColors: z.enum(["classic", "accessible"]).catch("classic"),
  ignoreWhitespace: z.boolean().catch(false),
  hideTests: z.boolean().catch(false),
  terminalSize: z.enum(["11", "12", "13", "14", "15", "16", "18"]).catch("13"),
  cursorBlink: z.boolean().catch(true),
  cursorStyle: z.enum(["block", "bar", "underline"]).catch("block"),
  scrollback: z.enum(["1000", "5000", "10000", "20000"]).catch("5000"),
});

export type DevicePreferences = Readonly<z.infer<typeof schema>>;

const device = preferenceStore<DevicePreferences>(
  "legioncode:device-preferences",
  schema.parse({}),
  (raw) => schema.parse(JSON.parse(raw)),
);

export function newChatProductMode(permissions: DevicePreferences["newChatPermissions"]) {
  return permissions === "default" ? DEFAULT_PRODUCT_MODE : permissions;
}

export const useDevicePreferences = device.useValue;
export const useDevicePreference = device.useField;
export const readDevicePreferences = device.read;

export function updateDevicePreferences(patch: Partial<DevicePreferences>) {
  device.write({ ...device.read(), ...patch });
}

export function restoreDevicePreferences() {
  device.reset();
  resetCloudAgentPreferences();
  resetSidebarView();
  resetComposerPreferences();
}
