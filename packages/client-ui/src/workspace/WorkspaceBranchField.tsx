import { useId } from "react";
import { ChevronDown, GitBranch, LoaderCircle, RefreshCw } from "lucide-react";

/** Branch presentation extracted from the existing authorized project picker. */
export function WorkspaceBranchField({
  id,
  label = "Starting branch",
  state,
  value,
  branches,
  defaultBranch,
  disabled = false,
  onChange,
  onRetry,
}: {
  id?: string;
  label?: string;
  state: "loading" | "ready" | "error";
  value: string;
  branches: readonly { name: string }[];
  defaultBranch: string;
  disabled?: boolean;
  onChange: (branch: string) => void;
  onRetry: () => void;
}) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  return (
    <div className="min-w-0 flex-1">
      <label htmlFor={inputId} className="mb-1.5 block text-sm text-zinc-400">
        {label}
      </label>
      {state === "loading" ? (
        <div role="status" className="flex h-10 items-center gap-2 text-sm text-zinc-400">
          <LoaderCircle className="animate-spin" size={14} /> Loading branches…
        </div>
      ) : state === "error" ? (
        <button type="button" onClick={onRetry} disabled={disabled}
          className="flex h-10 items-center gap-2 text-sm text-zinc-200 hover:text-white disabled:opacity-40">
          <RefreshCw size={13} /> Retry branch access
        </button>
      ) : (
        <div className="relative">
          <GitBranch className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" size={14} />
          <select id={inputId} value={value} onChange={(event) => onChange(event.target.value)} disabled={disabled}
            className="h-10 w-full cursor-pointer appearance-none truncate rounded-lg border border-white/10 bg-white/5 pl-10 pr-9 text-base text-white focus:border-white focus:outline-none disabled:opacity-40">
            {!value && <option disabled value="">Choose a branch</option>}
            {branches.map((branch) => (
              <option key={branch.name} value={branch.name}>
                {branch.name}{branch.name === defaultBranch ? " · default" : ""}
              </option>
            ))}
          </select>
          <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-zinc-400" size={14} />
        </div>
      )}
    </div>
  );
}
