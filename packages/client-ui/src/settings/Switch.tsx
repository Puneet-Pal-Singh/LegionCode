import { cn } from "../classnames.js";

export function SettingsSwitch({
  checked,
  onCheckedChange,
  disabled = false,
  label,
  descriptionId,
  className,
}: {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  label: string;
  descriptionId?: string;
  className?: string;
}): React.ReactElement {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-describedby={descriptionId}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      className={cn(
        "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors duration-200",
        checked
          ? "border-white bg-white"
          : "border-zinc-600 bg-zinc-800 hover:border-zinc-500",
        "disabled:cursor-not-allowed disabled:opacity-40",
        className,
      )}
    >
      <span
        className={cn(
          "block size-4 rounded-full shadow-sm transition-transform duration-200",
          checked ? "translate-x-[calc(100%+1px)] bg-zinc-950" : "translate-x-px bg-white",
        )}
      />
    </button>
  );
}
