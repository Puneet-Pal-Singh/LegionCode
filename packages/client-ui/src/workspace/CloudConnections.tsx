import { useState } from "react";
import { Globe, SquareArrowOutUpRight } from "lucide-react";
import type { CloudInspectionResult } from "@repo/platform-protocol";
import { EnvironmentDialog } from "./EnvironmentDialog.js";
import { summaryActionClass, summaryIconClass, summaryRowClass } from "./SummaryRows.js";
import type { Inspect } from "./CloudInspection.js";

export function CloudConnections({ data, inspect }: {
  data?: Extract<CloudInspectionResult, { kind: "describe" }>; inspect: Inspect;
}) {
  const [panel, open] = useState<"ssh" | number>();
  const [profile, edit] = useState(() => "legion-" + (data?.snapshotId ?? crypto.randomUUID()).slice(0, 12));
  const [pending, wait] = useState(false);
  const [result, show] = useState("");
  const [error, fail] = useState("");
  const close = () => { if (!pending) { open(undefined); fail(""); show(""); } };
  async function connect(port?: number) {
    wait(true); fail(""); show("");
    try {
      const response = await inspect(port ? { kind: "http", port } : { kind: "ssh", profile });
      if (response.kind === "http") show("HTTP " + response.status + "\n\n" + response.body);
      else if (response.kind === "ssh") {
        const command = "ssh -o HostKeyAlias=" + profile + " -p " + response.port + " " + response.user + "@" + response.host;
        show(command);
        try { await navigator.clipboard.writeText(command); }
        catch { fail("Clipboard unavailable. Copy the command below."); }
      } else throw new Error();
    } catch { fail(port ? "No preview available. Check that the server is listening on this port." : "Could not create an SSH profile. Check gateway and session access."); }
    finally { wait(false); }
  }
  const row = summaryRowClass + " " + summaryActionClass;
  return <>
    <button type="button" className={row} onClick={() => open("ssh")}><Globe className={summaryIconClass}/>SSH connection</button>
    {data?.ports?.map(port => <button type="button" className={row} key={port} onClick={() => { open(port); void connect(port); }}>
      <SquareArrowOutUpRight className={summaryIconClass}/>HTTP Preview · {port}
    </button>)}
    {panel !== undefined && <EnvironmentDialog title={panel === "ssh" ? "Set up SSH" : "HTTP Preview · " + panel} width={panel === "ssh" ? 504 : 820}
      close={close} action={panel === "ssh" ? "Create and copy command" : "Refresh"}
      disabled={pending || (panel === "ssh" && (!data?.ssh || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/.test(profile)))}
      save={() => void connect(typeof panel === "number" ? panel : undefined)}>
      {panel === "ssh" && <label className="block">Profile name
        <input className="my-2 w-full rounded-xl border border-white/10 bg-transparent p-3 focus:border-blue-500 focus:outline-none"
          value={profile} maxLength={80} onChange={e => { edit(e.target.value); show(""); }}/>
        <span className="text-zinc-400">{data?.ssh ? "Create a temporary profile and copy the command for your terminal. Your local SSH configuration stays unchanged."
          : "SSH requires an active checkout, SSH access in the published environment and a configured gateway."}</span>
      </label>}
      {pending && <p role="status">Connecting…</p>}
      {error && <p role="alert" className="text-rose-300">{error}</p>}
      {result && <pre className="mt-3 max-h-[50vh] select-text overflow-auto whitespace-pre-wrap break-all rounded-xl bg-black/40 p-3 text-xs">{result}</pre>}
    </EnvironmentDialog>}
  </>;
}
