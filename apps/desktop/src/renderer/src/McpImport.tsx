import { useState } from "react";
import { maskedMcpValue, privateArgument, variable, type Draft } from "../../shared/mcp";
import { ImportProblem, importMcp } from "../../shared/importMcp";
import { button, primary } from "./McpEditor";

function preview({ config, access }: Draft) {
  const options = { access, pool: config.pool, startupTimeoutMs: config.startupTimeoutMs, toolTimeoutMs: config.toolTimeoutMs, catalogTimeoutMs: config.catalogTimeoutMs };
  const values = config.type === "http" ? config.headers : config.env;
  const maskDefaults = (text: string) => text.replace(variable, ref => ref.replace(/:-.*}$/, ":-••••}"));
  const masked = Object.fromEntries(Object.entries(values).map(([key, value]) => [
    key, value.match(variable)?.map(maskDefaults).join(" ") || maskedMcpValue,
  ]));
  if (config.type === "stdio") {
    const args = config.args.map((arg, index) => {
      const secret = privateArgument(config.args, index);
      if (!secret) return maskDefaults(arg);
      const reference = secret.value.match(variable)?.map(maskDefaults).join(" ");
      return maskDefaults(secret.prefix) + (reference || maskedMcpValue);
    });
    return { ...options, cwd: config.cwd && maskDefaults(config.cwd), command: maskDefaults(config.command), args, env: masked };
  }
  return {
    ...options, url: maskDefaults(config.url).replace(/([?#]).*$/, "$1••••").replace(/\/\/[^/]+@/, "//••••@"),
    headers: masked,
    oauth: config.oauth,
  };
}

interface Props {
  initialSource?: string;
  existing: string[];
  busy: boolean;
  cancel: () => void;
  save: (entries: Draft[]) => void;
}

export function McpImport({ existing, busy, cancel, save, initialSource }: Props) {
  const [review, setReview] = useState<ReturnType<typeof importMcp> | undefined>(() => {
    if (!initialSource) return;
    try { return importMcp(initialSource, existing); }
    catch { return { choices: [], skipped: [{ name: "Plugin", reason: "Invalid MCP proposal" }], overrides: false }; }
  });
  const [selected, select] = useState<string[]>([]);
  const [source, setSource] = useState("");
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const available = 24 - existing.length;
  function parse(text: string) {
    setError("");
    try {
      const next = importMcp(text, existing);
      select(next.choices.slice(0, available).map(entry => entry.name));
      setReview(next);
    } catch (error) {
      setError(error instanceof ImportProblem ? error.message :
        "No server list found. Check the syntax and include mcpServers, mcp_servers or mcp.");
    }
  }
  async function read(file: File) {
    if (file.size > 256000) return setError("Choose a file under 256 KB or paste the MCP section.");
    setReading(true);
    try {
      parse(await file.text());
    } catch {
      setError("Could not read this file. Try pasting the MCP section.");
    } finally {
      setReading(false);
    }
  }
  return (
    <fieldset disabled={busy || reading} className="ui-surface-section min-w-0 space-y-4 p-5">
      <h3 className="text-base font-semibold">{review ? "Review import" : "Import servers"}</h3>
      {review ? (
        <>
          <p className="text-zinc-400">
            Check commands, arguments and destinations. Environment values, headers and recognized credential arguments are masked.
            Servers stay disabled until you check and enable them.
          </p>
          {review.overrides && <p role="status" className="text-amber-300">
            Project overrides need review. Access starts blocked for every project. Choose projects under server access before use.
          </p>}
          {review.skipped.length > 0 && (
            <details open={!review.choices.length} className="text-amber-300">
              <summary className="cursor-pointer">Skipped {review.skipped.length}</summary>
              <ul className="mt-1 max-h-40 overflow-auto text-xs">
                {review.skipped.map(item => <li key={item.name} className="break-all py-1">
                  {item.name.slice(0, 80)} · {item.reason}
                </li>)}
              </ul>
            </details>
          )}
          {review.choices.length > 0 && (
            <div className="flex items-center justify-between gap-3">
              <p role="status">{selected.length} selected · {available} slots available</p>
              <button className="text-zinc-300 hover:underline" onClick={() => select(selected.length
                ? [] : review.choices.slice(0, available).map(entry => entry.name))}>
                {selected.length ? "Clear selection" : "Select available"}
              </button>
            </div>
          )}
          <div className="max-h-72 divide-y divide-white/10 overflow-auto">
            {review.choices.map(entry => {
              const checked = selected.includes(entry.name);
              return (
                <div key={entry.name} className="flex items-start gap-3 py-3">
                  <input type="checkbox" className="mt-1" checked={checked} aria-label={"Import " + entry.name}
                    disabled={!checked && selected.length >= available}
                    onChange={() => select(checked ? selected.filter(name => name !== entry.name) : [...selected, entry.name])} />
                  <details className="min-w-0 flex-1">
                    <summary className="cursor-pointer break-all">
                      {entry.name} · {entry.config.type === "stdio" ? "Local command" :
                        entry.config.oauth ? "Streamable HTTP · Sign in after import" : "Streamable HTTP"}
                    </summary>
                    <pre className="mt-2 whitespace-pre-wrap break-all text-xs text-zinc-400">
                      {JSON.stringify(preview(entry), null, 2)}
                    </pre>
                  </details>
                </div>
              );
            })}
          </div>
        </>
      ) : (
        <>
          <p className="text-zinc-400">
            Choose a T3 Code, Claude, Cursor, OpenCode or Codex config. Desktop reads it locally
            and only saves the servers you select. Supported timeouts range from 1 to 120 seconds.
          </p>
          <label className={button + " relative cursor-pointer overflow-hidden focus-within:ring-2"}>
            {reading ? "Reading…" : "Choose config file"}
            <input type="file" accept=".json,.jsonc,.toml" className="absolute inset-0 cursor-pointer opacity-0"
              onChange={event => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void read(file);
              }} />
          </label>
          <label className="block">
            Or paste JSON, JSONC or TOML
            <textarea className="ui-input mt-1 block w-full px-3 py-2 font-mono text-sm" rows={7}
              value={source} onChange={event => setSource(event.target.value)}
              maxLength={256000} spellCheck={false} autoComplete="off"
              placeholder={'{"mcpServers":{"docs":{"command":"node","args":["/path/server.js"]}}}'} />
          </label>
        </>
      )}
      {error && <p role="alert" className="text-red-300">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        {review && !initialSource && <button className={button + " mr-auto"} onClick={() => setReview(undefined)}>Back</button>}
        <button className={button} onClick={cancel}>Cancel</button>
        {review ? (
          <button className={primary} disabled={!selected.length}
            onClick={() => save(review.choices.filter(entry => selected.includes(entry.name)).map(entry => review.overrides
              ? { ...entry, access: { ...entry.access, workspaceIds: [] } } : entry))}>
            Save disabled
          </button>
        ) : (
          <button className={primary} disabled={!source.trim()} onClick={() => parse(source)}>Review servers</button>
        )}
      </div>
    </fieldset>
  );
}
