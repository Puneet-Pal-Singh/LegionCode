import { SkillInstaller } from "./SkillInstaller";
import { useCallback, useEffect, useRef, useState } from "react";
import { SettingsSwitch } from "@legioncode/client-ui";
import type { AppServerClient } from "@legioncode/sdk";
import type { LocalWorkspaceGrant } from "@repo/platform-protocol";

type Params = Parameters<AppServerClient["workspaceSkills"]>[0];
type Result = Awaited<ReturnType<AppServerClient["workspaceSkills"]>>;
type Scope = Pick<LocalWorkspaceGrant, "workspaceId" | "grantedAt">;

export function DesktopSkillsSettings({ client, workspace }: {
  client: AppServerClient | null;
  workspace: Scope | null;
}) {
  if (!client || !workspace) return <p role="status">Open a local workspace to manage skills.</p>;
  return <SkillList key={workspace.workspaceId + workspace.grantedAt} client={client}
    workspaceId={workspace.workspaceId} grantedAt={workspace.grantedAt} />;
}

function SkillList({ client, workspaceId, grantedAt }: Scope & { client: AppServerClient }) {
  const [result, setResult] = useState<Result>();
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

  const visible = result?.skills.filter(skill =>
    [skill.name, skill.displayName ?? "", skill.description, skill.scope, skill.source].some(value =>
      value.toLowerCase().includes(query.trim().toLowerCase().replace(/^\$/, ""))));
  return (
    <section aria-label="Local skills" aria-busy={busy} className="space-y-4 text-sm text-zinc-300">
      <p>Type <code>$</code> or <code>/skill:</code> in chat to choose up to four skills. Without a selection, one skill can
        match your request automatically. Selected instructions go to your model on that turn.
        Project skills take priority over personal skills. Reload after adding or editing skills.</p>
      <p>Start a line with <code>/</code> to use a custom command. Put Markdown files in
        <code> .legioncode/commands</code> in your workspace or home folder.
        Use <code>$ARGUMENTS</code> for the rest of the line or <code>$1</code>, <code>$2</code> for individual arguments.</p>
      <details className="text-xs leading-5 text-zinc-400">
        <summary className="cursor-pointer text-zinc-200">Where skills live</summary>
        <p>Place a folder containing SKILL.md under .agents/skills in your workspace or home folder.
          Desktop also reads .legioncode/skills, .claude/skills, .opencode/skills and .codex/skills,
          plus ~/.config/opencode/skills and ~/.codex/skills/.system. Switches apply to this workspace.</p>
      </details>
      <SkillInstaller client={client} workspaceId={workspaceId} grantedAt={grantedAt}
        installed={result?.installed ?? []} busy={busy}
        change={operation => request({ ...operation, workspaceId, grantedAt })} />
      <div className="flex gap-3">
        <input type="search" aria-label="Search skills" placeholder="Search skills or sources"
          className="min-w-0 flex-1 rounded-lg border border-white/10 bg-white/5 px-3 py-2"
          value={query} onChange={event => setQuery(event.target.value)} />
        <button type="button" disabled={busy} onClick={() => void request({ action: "list", workspaceId, grantedAt, refresh: true })}
          className="rounded-lg border border-white/10 px-3 hover:bg-white/5 disabled:opacity-50">Reload</button>
      </div>
      {busy && <p role="status">Loading skills…</p>}
      {error && <p role="alert" className="text-amber-300">{error}</p>}
      {result?.incomplete && <p role="status">Some folders were invalid, unreadable or exceeded scan limits.</p>}
      {result && !result.skills.some(s => s.scope !== "app") && <p>To add your own skills, put a folder containing SKILL.md under
        <code> .agents/skills</code> in your project or home directory, then reload.</p>}
      {Boolean(result?.skills.length) && !visible?.length && <p>No matching skills.</p>}
      <ul className="divide-y divide-white/10">
        {visible?.map(skill => {
          const label = skill.name.startsWith("/") ? skill.name : "$" + skill.name;
          const expanded = preview === skill.name;
          const target = { workspaceId, grantedAt, name: skill.name };
          return (
            <li key={skill.name} className="space-y-2 py-4">
              <div className="flex items-center gap-3">
                <h3 className="min-w-0 flex-1 break-all font-medium text-white">{label}</h3>
                <SettingsSwitch checked={skill.enabled} disabled={busy} label={"Enable " + skill.name}
                  onCheckedChange={enabled => void request({ ...target, action: "set", enabled })} />
              </div>
              <p className="text-xs text-zinc-400">{skill.displayName && skill.displayName + " · "}{skill.scope} · {skill.source} {skill.plugin}{skill.agent && " · " + skill.agent}
                {skill.userInvocable === false ? (skill.implicit ? " · Automatic only" : " · Invocation blocked")
                  : !skill.implicit && " · Explicit only"}
                {skill.shadowed && " · Overrides " + skill.shadowed + " duplicate(s)"}</p>
              <p className="break-words">{skill.description}</p>
              <button type="button" aria-expanded={expanded} disabled={busy}
                className="text-blue-300 hover:underline"
                onClick={() => expanded ? setPreview("") : void request({ ...target, action: "preview" })}>
                {expanded ? "Close preview" : "Preview instructions"}
              </button>
              {expanded && <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-black/20 p-3 text-xs">
                {result?.preview}
              </pre>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
