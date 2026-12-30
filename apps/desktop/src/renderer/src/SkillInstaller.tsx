import { connectionAction as button } from "@legioncode/client-ui";
import { useState } from "react";
import type { AppServerClient } from "@legioncode/sdk";
import type { LocalWorkspaceGrant } from "@repo/platform-protocol";
import { localSkillLimits } from "@repo/platform-protocol/skills";
import { WorkspacePluginDirectory } from "./WorkspacePluginDirectory";
import { PluginServers } from "./PluginServers";

type Result = Awaited<ReturnType<AppServerClient["workspaceSkills"]>>;
type Bundle = NonNullable<Result["proposal"]>;
type Props = Pick<LocalWorkspaceGrant, "workspaceId" | "grantedAt"> & {
  client: AppServerClient;
  installed: NonNullable<Result["installed"]>;
  busy: boolean;
  change: (operation: { action: "install"; bundle: Bundle } | { action: "remove"; id: string }) => Promise<boolean>;
};

const importSize = localSkillLimits.importBytes / 1024 + " KiB";
const field = "ui-input w-full px-3 py-2";

function unpack(text: string) {
  if (!text.trimStart().startsWith("{")) return { text };
  const { mcpServers, ...instructions } = JSON.parse(text);
  return {
    text: JSON.stringify(instructions),
    servers: mcpServers === undefined ? undefined : JSON.stringify({ mcpServers }),
  };
}

export function SkillInstaller({ client, installed, workspaceId, grantedAt, busy, change }: Props) {
  const [mode, edit] = useState<"import" | "skill" | "command">();
  const [remove, confirm] = useState("");
  const [name, setName] = useState("");
  const [description, describe] = useState("");
  const [body, write] = useState("");
  const [agent, restrict] = useState("");
  const [error, fail] = useState("");
  const [url, setUrl] = useState("");
  const [reading, wait] = useState(false);
  const [review, show] = useState<{ bundle: Bundle; servers?: string }>();

  function reset() {
    show(undefined);
    edit(undefined);
    confirm("");
    setUrl("");
    setName("");
    describe("");
    write("");
    restrict("");
    fail("");
  }

  async function read(file: File) {
    wait(true);
    fail("");
    try {
      if (file.size > localSkillLimits.importBytes) throw new Error();
      write(await file.text());
    } catch { fail("Choose a readable Markdown or JSON file up to " + importSize + "."); }
    finally { wait(false); }
  }

  async function loadPublic() {
    wait(true);
    fail("");
    try {
      write(await window.desktop.publicInstructions(url.trim()));
    } catch {
      fail("Use a public GitHub link to a Markdown or JSON file up to " + importSize + ". You can also choose a local file.");
    } finally { wait(false); }
  }

  async function inspect(definition = body) {
    wait(true);
    fail("");
    try {
      const input = mode === "import" || !mode ? unpack(definition) : {
        text: JSON.stringify({ name, [mode === "command" ? "commands" : "skills"]:
          [{ name, description, body, agent: agent || undefined }] }),
        servers: undefined,
      };
      if (new TextEncoder().encode(JSON.stringify(input.text)).length > 240000) throw new Error();
      const { proposal } = await client.workspaceSkills({ action: "inspect", workspaceId, grantedAt, text: input.text });
      if (!proposal) throw new Error();
      show({ bundle: proposal, servers: input.servers });
    } catch {
      fail("Cannot install this definition. Check the format, workspace access and size. Use unique lowercase names with digits or single hyphens. Built-in commands are reserved.");
    } finally { wait(false); }
  }

  return <fieldset disabled={busy || reading} className="lc-preference-rows min-w-0 space-y-4 rounded-xl border border-white/10 bg-[var(--lc-color-surface)] p-5">
    <legend className="px-1 font-medium">Workspace plugins</legend>
    {!mode && <>
      <WorkspacePluginDirectory installed={installed.map(item => item.id)} choose={definition => {
        edit("import");
        write(definition);
        void inspect(definition);
      }} />
      {installed.map(item => <div key={item.id} className="lc-catalog-row flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 break-all">{item.id}
          <p className="text-xs text-zinc-400">{item.names.join(" · ")}</p>
        </div>
        {remove === item.id ? <div className="flex shrink-0 gap-3">
          <button type="button" onClick={() => confirm("")}>Cancel</button>
          <button type="button" className="text-red-300"
            onClick={async () => { if (await change({ action: "remove", id: item.id })) reset(); }}>Remove plugin</button>
        </div> : <button type="button" className={button} onClick={() => confirm(item.id)}>Remove</button>}
      </div>)}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} onClick={() => edit("import")}>Import skill or plugin</button>
        <button type="button" className={button} onClick={() => edit("skill")}>New skill</button>
        <button type="button" className={button} onClick={() => edit("command")}>New command</button>
      </div>
    </>}
    {mode && !review && <>
      {mode === "import" ? <>
        <label className="block">Choose a standalone SKILL.md or JSON plugin
          <input type="file" accept=".md,.json" className="mt-2 block max-w-full" onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void read(file);
          }} />
        </label>
        <div className="flex flex-wrap items-end gap-2">
          <label className="min-w-0 flex-1">Public GitHub file
            <input className={field} type="url" autoComplete="off" spellCheck={false} value={url}
              placeholder="https://github.com/owner/repo/blob/main/SKILL.md"
              onChange={event => setUrl(event.target.value)} />
          </label>
          <button type="button" className={button} disabled={!url.trim() || !!body} onClick={() => void loadPublic()}>Load file</button>
        </div>
        <p className="text-xs text-zinc-400">Fetches a single public file. Review its contents below before installing. Clear the contents to load another link.</p>
        <details className="text-xs text-zinc-400"><summary>Plugin format and limits</summary>
          <p>JSON needs a name and skills or commands arrays. Each entry needs name, description and body.
            Optional agent is plan or build. Skills default to explicit use unless implicit is true.
            Optional mcpServers are reviewed separately. Keep linked files in a discovered skill folder.
            Each import can use up to {importSize}. Each workspace supports up to {localSkillLimits.installed} installed entries within {localSkillLimits.storageBytes / 1024} KiB.</p>
        </details>
      </> : <>
        <label className="block">{mode === "command" ? "Command name (without /)" : "Skill name (without $)"}
          <input className={field} value={name} maxLength={64} onChange={e => setName(e.target.value)} /></label>
        <label className="block">Description
          <input className={field} value={description} maxLength={1024} onChange={e => describe(e.target.value)} /></label>
        <label className="block">Available in
          <select className={field} value={agent} onChange={e => restrict(e.target.value)}>
            <option value="">Plan and Build</option><option value="plan">Plan</option><option value="build">Build</option>
          </select></label>
      </>}
      <label className="block">{mode === "import" ? "File contents or pasted definition" : "Instructions"}
        <textarea className={field + " font-mono text-xs"} rows={6} maxLength={localSkillLimits.importBytes} spellCheck={false}
          value={body} onChange={e => write(e.target.value)} /></label>
      {error && <p role="alert" className="text-amber-300">{error}</p>}
      <button type="button" className={button} disabled={!body.trim() || (mode !== "import" && (!name || !description))}
        onClick={() => void inspect()}>Review instructions</button>
    </>}
    {review && <>
      <h4 className="break-all font-medium">Review {review.bundle.name}</h4>
      <p>Only install trusted instructions. Desktop stores them locally for this workspace and sends selected
        instructions to the model. Installing grants no tool permissions.</p>
      {[...review.bundle.skills ?? [], ...review.bundle.commands ?? []].map((entry, index) =>
        <div key={index} className="break-words">
          <strong>{index < (review.bundle.skills?.length ?? 0) ? "$" : "/"}{entry.name}</strong>
          {" · "}{entry.agent ?? "Plan and Build"}{" · "}
          {"implicit" in entry && entry.implicit ? "Automatic matching enabled" : "Explicit only"}
          <p>{entry.description}</p>
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded bg-black/20 p-2 text-xs">{entry.body}</pre>
        </div>)}
      {review.servers && <PluginServers workspaceId={workspaceId} source={review.servers} />}
      <button type="button" className={button} onClick={() => show(undefined)}>Back</button>
      <button type="button" className={button + " ml-2"} onClick={async () => {
        if (await change({ action: "install", bundle: review.bundle })) reset();
      }}>Install instructions</button>
    </>}
    {mode && <button type="button" className="ml-3" onClick={reset}>Cancel</button>}
  </fieldset>;
}
