import { useState } from "react";
import { Globe, SquareArrowOutUpRight } from "lucide-react";
import { CloudAccessRow } from "./CloudAccessRow.js";
import type { CloudInspectionAccess } from "./cloudInspectionAccess.js";
import { EnvironmentDialog } from "./EnvironmentDialog.js";
import type { Inspect } from "./CloudInspection.js";

type Target = "ssh" | number;
type Props = { access: CloudInspectionAccess; inspect: Inspect };

export function CloudConnections({ access, inspect }: Props) {
  const [panel, open] = useState<Target>();
  return <>
    <CloudAccessRow icon={Globe} label="SSH connection" reason={access.ssh} open={() => open("ssh")} />
    {access.http && <CloudAccessRow icon={SquareArrowOutUpRight} label="HTTP ports"
      reason={access.http} />}
    {access.ports.map(port => <CloudAccessRow key={port} icon={SquareArrowOutUpRight}
      label={"HTTP port · " + port} open={() => open(port)} />)}
    {panel !== undefined && (panel === "ssh" ? !access.ssh : access.ports.includes(panel)) &&
      <ConnectionDialog target={panel} inspect={inspect} close={() => open(undefined)} />}
  </>;
}

function ConnectionDialog({ target, inspect, close }: { target: Target; inspect: Inspect; close: () => void }) {
  const [profile, edit] = useState(() => "legion-" + crypto.randomUUID().slice(0, 12));
  const [pending, wait] = useState(false);
  const [result, show] = useState("");
  const [error, fail] = useState("");
  const ssh = target === "ssh";
  const valid = !ssh || /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/.test(profile);
  async function connect() {
    if (pending || !valid) return;
    wait(true); fail(""); show("");
    try {
      const response = await inspect(ssh ? { kind: "ssh", profile } : { kind: "http", port: target });
      if (!ssh && response.kind === "http") show("HTTP " + response.status);
      else if (ssh && response.kind === "ssh") {
        show("ssh -o HostKeyAlias=" + profile + " -p " + response.port + " " + response.user + "@" + response.host);
      } else throw new Error();
    } catch {
      fail(ssh ? "Could not create an SSH profile. Check gateway and session access."
        : "Port unavailable. Check checkout access and the listening service.");
    } finally { wait(false); }
  }
  return <EnvironmentDialog title={ssh ? "Set up SSH" : "HTTP port · " + target} width={504}
    close={close} action={ssh ? "Create command" : "Check port"} disabled={pending || !valid} save={() => void connect()}>
    {ssh ? <label className="block">Profile name
      <input className="my-2 w-full rounded-xl border border-white/10 bg-transparent p-3 focus:border-blue-500 focus:outline-none"
        value={profile} disabled={pending} aria-invalid={!valid} maxLength={80} onChange={e => { edit(e.target.value); show(""); fail(""); }}/>
      <span className="text-zinc-400">{valid ? "Create a temporary profile. Keep the command private."
        : "Start with a letter or number. Use letters, numbers, dots, underscores or hyphens."}</span>
    </label> : <p>Request the service status through Cloud. Response content stays hidden for privacy.</p>}
    {pending && <p role="status">Connecting…</p>}
    {error && <p role="alert" className="text-rose-300">{error}</p>}
    {result && <pre className="mt-3 select-text whitespace-pre-wrap break-all rounded-xl bg-black/40 p-3 text-xs">{result}</pre>}
    {ssh && result && <button type="button" className="mt-3 rounded-xl bg-white/5 px-4 py-2 hover:bg-white/10"
      onClick={async () => {
        try { await navigator.clipboard.writeText(result); fail(""); }
        catch { fail("Clipboard unavailable. Select and copy the command."); }
      }}>Copy command</button>}
  </EnvironmentDialog>;
}
