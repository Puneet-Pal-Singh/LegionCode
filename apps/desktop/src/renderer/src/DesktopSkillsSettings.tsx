import { skillContextLimits } from "@repo/platform-protocol/skills";
import { SkillInstaller } from "./SkillInstaller";
import { useCallback, useEffect, useRef, useState } from "react";
import { ConnectionGroup, ConnectionSearch, ConnectionTabs, SettingsSwitch, connectionAction } from "@legioncode/client-ui";
import type { AppServerClient } from "@legioncode/sdk";
import type { LocalWorkspaceGrant } from "@repo/platform-protocol";

type Params = Parameters<AppServerClient["workspaceSkills"]>[0];
type Result = Awaited<ReturnType<AppServerClient["workspaceSkills"]>>;
type Scope = Pick<LocalWorkspaceGrant, "workspaceId" | "grantedAt">;

export function DesktopSkillsSettings({ client, workspace }: {
  client: AppServerClient | null;
  workspace: Scope | null;
}) {
  if (!client || !workspace) return (
    <div className="lc-catalog-empty rounded-xl border border-white/10 px-5 py-10 text-center" role="status">
      <h3 className="text-lg font-semibold">Open a local workspace to manage skills</h3>
      <p className="mt-2 text-zinc-400">Skills, commands and plugins are enabled separately for each workspace.</p>
    </div>
  );
  return <SkillList key={workspace.workspaceId + workspace.grantedAt} client={client}
    workspaceId={workspace.workspaceId} grantedAt={workspace.grantedAt} />;
}

function SkillList({ client, workspaceId, grantedAt }: Scope & { client: AppServerClient }) {
  const [result, setResult] = useState<Result>();
  const [view, setView] = useState<"Installed" | "Plugins & imports">("Installed");
  const [query, setQuery] = useState("");
  const [preview, setPreview] = useState("");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const revision = useRef(0);
  const request = useCallback(async (params: Params) => {
    const id = ++revision.current;
    setBusy(true);
    setError("");
    try {
      const next = await client.workspaceSkills(params);
      if (revision.current !== id) return false;
      setResult(next);
      setPreview(params.action === "preview" ? params.name : "");
      return true;
    } catch {
      if (revision.current === id) setError(params.action === "set"
        ? "Could not save this change. Reload to check the current setting."
        : params.action === "install" || params.action === "remove"
          ? "Could not change the plugin. Reload and check name conflicts or workspace limits."
        : "Could not read skills. Check workspace access and try again.");
      return false;
    } finally {
      if (revision.current === id) setBusy(false);
    }
  }, [client]);
  const reload = useCallback(() => request({ action: "list", workspaceId, grantedAt }),
    [request, workspaceId, grantedAt]);
  useEffect(() => {
    void reload();
    return () => { revision.current++; };
  }, [reload]);

  const term = query.trim().toLowerCase().replace(/^(?:\$|\/skill:)/, "");
  const visible = result?.skills.filter(skill =>
    [skill.name, skill.displayName ?? "", skill.description, skill.scope, skill.source, skill.plugin ?? ""]
      .some(value => value.toLowerCase().includes(term)));
  return (
    <section aria-label="Local skills" aria-busy={busy} className="lc-connections flex min-w-0 flex-col gap-5 text-zinc-100">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <ConnectionTabs label="Skill views" options={["Installed", "Plugins & imports"] as const}
          value={view} onChange={setView} disabled={busy} />
        <button type="button" disabled={busy} className={connectionAction}
          onClick={() => void request({ action: "list", workspaceId, grantedAt, refresh: true })}>Reload</button>
      </div>
      <div hidden={view !== "Plugins & imports"}>
        <SkillInstaller client={client} workspaceId={workspaceId} grantedAt={grantedAt}
          installed={result?.installed ?? []} busy={busy}
          change={operation => request({ ...operation, workspaceId, grantedAt })} />
      </div>
      {busy && <p role="status">Loading skills…</p>}
      {error && <p role="alert" className="text-amber-300">{error}</p>}
      {result?.incomplete && <p role="status">Some folders were invalid, unreadable or exceeded scan limits.</p>}
      {view === "Installed" && <>
        <p className="lc-settings-note text-zinc-400">
          Choose up to {skillContextLimits.instructions} skills with <code>$</code> or <code>/skill:</code> in chat.
          Start a line with <code>/</code> to run a command. Switches apply to this workspace.
        </p>
        <ConnectionSearch label="Search skills, commands or sources" value={query} onChange={setQuery} />
        {result && !visible?.length && <p role="status">{term ? "No matching skills or commands." : "No skills installed yet."}</p>}
        {!!visible?.length && <ConnectionGroup title="Skills and commands">
          <ul className="divide-y divide-white/10">
            {visible?.map(skill => {
              const label = skill.name.startsWith("/") ? skill.name : "$" + skill.name;
              const expanded = preview === skill.name;
              const target = { workspaceId, grantedAt, name: skill.name };
              return (
                <li key={skill.name} className="lc-catalog-row flex flex-wrap items-center gap-3 px-4 py-4">
                  <div className="lc-connection-label min-w-0 flex-1">
                    <strong className="break-all font-medium">{skill.displayName || label}</strong>
                    <small className="block break-words text-zinc-400">{skill.description}</small>
                    <small className="mt-1 block break-all text-zinc-400">
                      {skill.displayName && label + " · "}{skill.scope} · {skill.source} {skill.plugin}{skill.agent && " · " + skill.agent}
                      {skill.userInvocable === false ? (skill.implicit ? " · Automatic only" : " · Invocation blocked")
                        : !skill.implicit && " · Explicit only"}
                      {skill.shadowed && " · Overrides " + skill.shadowed + " duplicate(s)"}
                    </small>
                  </div>
                  <button type="button" aria-expanded={expanded} disabled={busy}
                    className={connectionAction} aria-label={(expanded ? "Close preview for " : "Preview instructions for ") + label}
                    onClick={() => expanded ? setPreview("") : void request({ ...target, action: "preview" })}>
                    {expanded ? "Close preview" : "Preview"}
                  </button>
                  <SettingsSwitch checked={skill.enabled} disabled={busy} label={"Enable " + skill.name}
                    onCheckedChange={enabled => void request({ ...target, action: "set", enabled })} />
                  {expanded && <pre className="max-h-64 min-w-0 basis-full overflow-auto whitespace-pre-wrap break-words rounded-lg bg-black/20 p-3 text-xs">
                    {result?.preview}
                  </pre>}
                </li>
              );
            })}
          </ul>
        </ConnectionGroup>}
        <details className="space-y-2 leading-6 text-zinc-400">
          <summary className="cursor-pointer text-zinc-200">Using skills and commands</summary>
          <p>Selected instructions go to your model for one turn. If you don’t choose a skill, one can match automatically.
            Project skills take priority over personal skills.</p>
          <p>Place folders containing SKILL.md under .agents/skills in the workspace or home folder, then reload.
            Desktop also reads .legioncode/skills, .claude/skills, .opencode/skills and .codex/skills,
            plus ~/.config/opencode/skills and ~/.codex/skills/.system.</p>
          <p>Save Markdown commands in <code>.legioncode/commands</code> in the workspace or home folder.
            Use <code>$ARGUMENTS</code> for the rest of the line or <code>$1</code> and <code>$2</code> for individual arguments.</p>
        </details>
      </>}
    </section>
  );
}
