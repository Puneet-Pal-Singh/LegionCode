import { checkPackage, inspectPackage, installedPackages } from "./packages.js";
import { withReferences } from "./references.js";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { NativeFilesystemBridge } from "@legioncode/execution-engine/runtime/desktop/NativeFilesystemBridge";
import type { LocalPersistence } from "@repo/event-store/local";
import type { LocalWorkspaceExecutionBinding, LocalWorkspaceFilesystemBinding, LocalWorkspaceService } from "../local-workspace.js";
import type { LocalSkillsParams, LocalSkillsResult, SkillSummary } from "./contract.js";
import { appSkills } from "@repo/platform-protocol/app-skills";
import { discoverSkills, readSkill, redactHome } from "./discovery.js";

type Catalog = Awaited<ReturnType<typeof discoverSkills>>;
export type SkillAccess = {
  installed: ReturnType<typeof installedPackages>["installed"];
  skills: SkillSummary[];
  incomplete: boolean;
  load(name: string): Promise<string>;
};

export class LocalSkills {
  private cache?: { key: string; expires: number; catalog: Catalog };
  private packages?: { key: string; data: ReturnType<typeof installedPackages> };
  private active = 0;

  constructor(
    private readonly workspaces: LocalWorkspaceService,
    private readonly store: Pick<LocalPersistence, "skillPreferences" | "skillPackages">,
    private readonly helperPath: string,
  ) {}

  readonly request = async (params: LocalSkillsParams): Promise<LocalSkillsResult> => {
    if (this.active >= 2) throw new Error("Skill discovery is busy");
    this.active++;
    try {
      const binding = await this.workspaces.bindForFilesystem(params.workspaceId);
      try {
        if (binding.workspace.grantedAt !== params.grantedAt) throw new Error("Workspace grant changed");
        if ((params.action === "list" && params.refresh) || params.action === "install") this.cache = undefined;
        if (params.action === "remove") {
          binding.assertCurrent();
          this.store.skillPackages(binding.workspace, { remove: params.id });
          this.packages = undefined;
        }
        if (params.action === "inspect" || params.action === "install") {
          const bundle = params.action === "install" ? params.bundle : inspectPackage(params.text);
          await this.withCatalog(binding, binding.signal, async ({ skills, installed }) => {
            checkPackage(bundle, skills, installed);
            if (params.action === "install") {
              binding.assertCurrent();
              this.store.skillPackages(binding.workspace, { install: bundle.name, content: JSON.stringify(bundle) });
              this.packages = undefined;
            }
          });
          if (params.action === "inspect") return { skills: [], incomplete: false, proposal: bundle };
        }
        return await this.withCatalog(binding, binding.signal, async ({ skills, incomplete, installed, load }) => {
          if (params.action === "preview") {
            const body = await load(params.name);
            const preview = body.length <= 8192 ? body : body.slice(0, 8160) + "\n… [preview truncated]";
            return { skills, installed, incomplete, preview };
          }
          if (params.action === "set") {
            const skill = skills.find(item => item.name === params.name);
            if (!skill) throw new Error("Skill unavailable");
            binding.assertCurrent();
            this.store.skillPreferences(binding.workspace, params, installed.flatMap(item => item.names));
            skill.enabled = params.enabled;
          }
          return { skills, installed, incomplete };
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
      if (this.packages?.key !== key) {
        this.packages = { key, data: installedPackages(this.store.skillPackages(workspace)) };
      }
      const { installed, entries } = this.packages.data;
      const disabled = this.store.skillPreferences(workspace, undefined, [...entries.keys()]);
      const defaults = new Map([...entries.values(), ...appSkills]
        .filter(skill => !catalog.entries.has(skill.name)).map(skill => [skill.name, skill]));
      const result = await use({
        installed, incomplete: catalog.incomplete,
        skills: [
          ...Array.from(catalog.entries.values(), ({ directory, file, ...summary }) =>
            ({ ...summary, enabled: !disabled.has(summary.name) })),
          ...Array.from(defaults.values(), ({ body, ...skill }) => ({ ...skill, enabled: !disabled.has(skill.name) })),
        ],
        load: async name => {
          const builtIn = defaults.get(name);
          if (builtIn) return builtIn.body;
          const location = catalog.entries.get(name);
          const current = location && await readSkill(readers, location, signal).catch(error => {
            this.cache = undefined;
            throw error;
          });
          if (!current || current.entry.name !== name || location.description !== current.entry.description ||
              location.agent !== current.entry.agent || location.userInvocable !== current.entry.userInvocable || location.implicit !== current.entry.implicit) {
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
