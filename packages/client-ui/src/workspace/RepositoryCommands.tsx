import { useState } from "react";
import { readRepositoryText, type ReadContents, type RepositorySource } from "./readRepositoryText.js";
import { useDevicePreference } from "../settings/devicePreferences.js";

type Commands = { names: string[]; manager?: string };

async function readCommands(read: ReadContents, source: RepositorySource): Promise<Commands> {
  const { text } = await readRepositoryText(read, source, "package.json");
  const manifest: unknown = JSON.parse(text);
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw new Error("Invalid manifest");
  const scripts = "scripts" in manifest ? manifest.scripts : null;
  const manager = "packageManager" in manifest && typeof manifest.packageManager === "string"
    ? /^(npm|pnpm|yarn|bun)@/.exec(manifest.packageManager)?.[1] : undefined;
  // Never copy script bodies, flags or shell syntax from a repository.
  const names = scripts && typeof scripts === "object" && !Array.isArray(scripts)
    ? Object.entries(scripts).filter(([name, body]) =>
      /^[a-zA-Z0-9_][a-zA-Z0-9_:.-]{0,95}$/.test(name) && typeof body === "string" && body.trim()
    ).map(([name]) => name).sort() : [];
  return { names, manager };
}

export function RepositoryCommands({ source, read, insert, buttonClass }: {
  source: RepositorySource;
  read: ReadContents;
  insert?: { remaining: number; append: (text: string) => void };
  buttonClass: string;
}) {
  const preference = useDevicePreference("cloudPackageManager");
  const [commands, setCommands] = useState<Commands>();
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const manager = preference === "auto" ? commands?.manager ?? "npm" : preference;
  const command = manager + " run " + name;

  async function load() {
    setPending(true);
    setMessage("");
    setCommands(undefined);
    try {
      const result = await readCommands(read, source);
      setCommands(result);
      setName(result.names[0] ?? "");
      if (!result.names.length) setMessage("No supported scripts in the root package.json.");
    } catch {
      setMessage("Couldn’t read package.json. Check the branch, GitHub access and root file (up to 128 KB).");
    } finally {
      setPending(false);
    }
  }

  async function applyCommand() {
    if (insert) {
      const text = "\n\nProject command — " + command;
      if (text.length > insert.remaining) return setMessage("Shorten your request to insert this command.");
      insert.append(text);
      setMessage("Added to request.");
      return;
    }
    try {
      await navigator.clipboard.writeText(command);
      setMessage("Copied.");
    } catch {
      setMessage("Clipboard unavailable. Select and copy " + command);
    }
  }

  return <div className="flex min-w-0 flex-wrap items-center gap-2">
    {commands && name && <>
      <select aria-label="Project command" className={buttonClass + " min-w-0 max-w-full bg-zinc-900"}
        value={name} onChange={event => { setName(event.currentTarget.value); setMessage(""); }}>
        {commands.names.map(value => <option key={value} value={value}>{manager} run {value}</option>)}
      </select>
      <button type="button" className={buttonClass} onClick={() => void applyCommand()}>
        {insert ? "Insert command" : "Copy"}
      </button>
    </>}
    <button type="button" className={buttonClass} disabled={pending} onClick={() => void load()}>
      {pending ? "Reading scripts…" : commands ? "Refresh scripts" : "Load scripts"}
    </button>
    {message && <small className="w-full break-words" role="status">{message}</small>}
  </div>;
}
