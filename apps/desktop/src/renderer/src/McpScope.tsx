import { getLaunchSupportedProviders } from "@repo/shared-types";
import { useState } from "react";
import type { McpAccess, McpCommand, Server } from "../../shared/mcp";
import { button } from "./McpEditor";

export interface McpProject { id: string; name: string }

const providers = getLaunchSupportedProviders().map(({ providerId, displayName }) => ({
  id: String(providerId), name: displayName,
}));

function AccessList({ label, options, value, change }: {
  label: string;
  options: McpProject[];
  value?: string[];
  change: (ids?: string[]) => void;
}) {
  const extra = value?.filter(id => !options.some(o => o.id === id)) ?? [];
  return (
    <fieldset className="min-w-0 space-y-2">
      <label className="flex gap-2 font-medium">
        <input type="checkbox" checked={!value} onChange={e => change(e.target.checked ? undefined : [])} />
        All {label}
      </label>
      {value && <div className="grid grid-cols-2 gap-2">
        {[...options, ...extra.map(id => ({ id, name: id }))].map(({ id, name }) =>
          <label key={id} className="flex min-w-0 items-center gap-2 text-zinc-300">
            <input type="checkbox" checked={value.includes(id)} onChange={e =>
              change(e.target.checked ? [...value, id] : value.filter(item => item !== id))} />
            <span className="truncate" title={name}>{name}</span>
          </label>)}
        {!value.length && <p className="col-span-2 text-amber-200">No {label} allowed.</p>}
      </div>}
    </fieldset>
  );
}

export function McpScope({ server, project, run }: {
  server: Server;
  project?: McpProject;
  run: (request: McpCommand) => void;
}) {
  const [scope, setScope] = useState<McpAccess>(server.access ?? {});
  const spaces = server.access?.workspaceIds;
  const models = server.access?.providerIds;
  const current = project && spaces?.includes(project.id);
  return (
    <details className="text-xs">
      <summary className="cursor-pointer leading-5 text-zinc-300">
        {spaces ? current && spaces.length === 1 ? project?.name : spaces.length + " projects" : "All projects"}
        {" · "}{models ? models.length + " providers" : "All providers"}
        {server.access?.agentIds?.length === 0 && " · Agent access paused"}
      </summary>
      <div className="mt-3 space-y-4 border-t border-white/10 pt-3">
        {server.access?.enabledTools && <p className="break-all">Imported allowlist · {server.access.enabledTools.join(", ") || "No tools"}</p>}
        {server.access?.disabledTools?.length ? <p className="break-all">Excluded tools · {server.access.disabledTools.join(", ")}</p> : null}
        <AccessList label="projects" value={scope.workspaceIds} options={project ? [project] : []}
          change={workspaceIds => setScope({ ...scope, workspaceIds })} />
        <p className="text-zinc-400">Open a project to add it here. Provider and project restrictions both apply.</p>
        <AccessList label="providers" value={scope.providerIds} options={providers}
          change={providerIds => setScope({ ...scope, providerIds })} />
        <label className="flex gap-2">
          <input type="checkbox" checked={scope.agentIds?.length !== 0}
            onChange={e => setScope({ ...scope, agentIds: e.target.checked ? ["native"] : [] })} />
          Allow LegionCode Build
        </label>
        <button className={button} onClick={() => run({ action: "access", revision: server.revision, access: scope })}>
          Save access
        </button>
      </div>
    </details>
  );
}
