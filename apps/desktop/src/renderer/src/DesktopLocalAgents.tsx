import { harnessLabels } from "@legioncode/client-ui";
import { HarnessKindSchema, type HarnessKind } from "@repo/platform-protocol";
import { useState } from "react";

export function DesktopLocalAgents({ project, onOpen }: {
  project?: string;
  onOpen: (kind: HarnessKind) => boolean;
}) {
  const [blocked, setBlocked] = useState(false);
  return (
    <section className="grid gap-2" aria-label="Local agents">
      <h3 className="break-words text-sm font-medium">Local agents{project ? " · " + project : ""}</h3>
      <div className="desktop-sidebar-tools desktop-agent-tools">
        {HarnessKindSchema.options.map((kind) => (
          <button key={kind} type="button" onClick={() => setBlocked(!onOpen(kind))}>
            {harnessLabels[kind]}
          </button>
        ))}
      </div>
      <p className="text-xs text-zinc-400">
        Opens the installed CLI in this project. Sign in and approve changes in its terminal.
      </p>
      {blocked && <p role="alert">Could not open a terminal. Check project access and close an unused terminal.</p>}
    </section>
  );
}
