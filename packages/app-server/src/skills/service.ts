import { withReferences } from "./references.js";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { NativeFilesystemBridge } from "@legioncode/execution-engine/runtime/desktop/NativeFilesystemBridge";
import type { LocalPersistence } from "@repo/event-store/local";
import type { LocalWorkspaceExecutionBinding, LocalWorkspaceFilesystemBinding, LocalWorkspaceService } from "../local-workspace.js";
import type { LocalSkillsParams, LocalSkillsResult, SkillSummary } from "./contract.js";
import { appSkills } from "./builtins.js";
import { discoverSkills, readSkill, redactHome } from "./discovery.js";

type Catalog = Awaited<ReturnType<typeof discoverSkills>>;
export type SkillAccess = {
  skills: SkillSummary[];
  incomplete: boolean;
  load(name: string): Promise<string>;
};

export class LocalSkills {
  private cache?: { key: string; expires: number; catalog: Catalog };
  private active = 0;

  constructor(
    private readonly workspaces: LocalWorkspaceService,
    private readonly preferences: LocalPersistence["skillPreferences"],
    private readonly helperPath: string,
  ) {}

  readonly request = async (params: LocalSkillsParams): Promise<LocalSkillsResult> => {
    if (this.active >= 2) throw new Error("Skill discovery is busy");
    this.active++;
    try {
      const binding = await this.workspaces.bindForFilesystem(params.workspaceId);
      try {
        if (binding.workspace.grantedAt !== params.grantedAt) throw new Error("Workspace grant changed");
        if (params.action === "list" && params.refresh) this.cache = undefined;
        return await this.withCatalog(binding, binding.signal, async ({ skills, incomplete, load }) => {
          if (params.action === "preview") {
            const body = await load(params.name);
            const preview = body.length <= 8192 ? body : body.slice(0, 8160) + "\n… [preview truncated]";
            return { skills, incomplete, preview };
          }
          if (params.action === "set") {
            const skill = skills.find(item => item.name === params.name);
            if (!skill) throw new Error("Skill unavailable");
            binding.assertCurrent();
            this.preferences(binding.workspace, params);
            skill.enabled = params.enabled;
          }
          return { skills, incomplete };
        });
      } finally { await binding.close(); }
    } finally { this.active--; }
  };

  async withCatalog<T>(
    binding: LocalWorkspaceExecutionBinding | LocalWorkspaceFilesystemBinding,
    signal: AbortSignal,
    use: (access: SkillAccess) => Promise<T>,
  ): Promise<T> {
    binding.assertCurrent();
    const { workspace, generation } = binding;
    const key = JSON.stringify([workspace.workspaceId, workspace.grantedAt, generation]);
    const home = await open(homedir(), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try {
      const readers = {
        project: new NativeFilesystemBridge({
          helperPath: this.helperPath, rootDirectory: binding.rootDirectory,
          observeExecution: binding.observeNativeExecution,
        }),
        personal: new NativeFilesystemBridge({ helperPath: this.helperPath, rootDirectory: home }),
      };
      const cached = this.cache;
      const catalog = cached?.key === key && cached.expires > Date.now()
        ? cached.catalog : await discoverSkills(readers, signal);
      binding.assertCurrent();
      // Each directory and file read crosses the native helper boundary. Reuse
      // metadata between turns, but read selected instructions again on use.
      if (catalog !== cached?.catalog) this.cache = { key, catalog, expires: Date.now() + 300_000 };
      const disabled = this.preferences(workspace);
      const defaults = appSkills.filter(skill => !catalog.entries.has(skill.name));
      const result = await use({
        incomplete: catalog.incomplete,
        skills: [
          ...Array.from(catalog.entries.values(), ({ directory, file, ...summary }) =>
            ({ ...summary, enabled: !disabled.has(summary.name) })),
          ...defaults.map(({ body, ...skill }) => ({ ...skill, enabled: !disabled.has(skill.name) })),
        ],
        load: async name => {
          const builtIn = defaults.find(skill => skill.name === name);
          if (builtIn) return builtIn.body;
          const location = catalog.entries.get(name);
          const current = location && await readSkill(readers, location, signal).catch(error => {
            this.cache = undefined;
            throw error;
          });
          if (!current || current.entry.name !== name || location.agent !== current.entry.agent || location.userInvocable !== current.entry.userInvocable || location.implicit !== current.entry.implicit) {
            this.cache = undefined;
            throw new Error("Skill changed during use");
          }
          const body = location.file === "SKILL.md" && location.scope !== "app"
            ? await withReferences(readers[location.scope], location.directory, current.body, signal)
            : current.body;
          return redactHome(body);
        },
      });
      binding.assertCurrent();
      signal.throwIfAborted();
      return result;
    } finally { await home.close(); }
  }
}
