import type { ComponentProps } from "react";
import { cn } from "./classnames.js";

export function MenuItem({ className, ...props }: ComponentProps<"button">) {
  return (
    <button
      type="button"
      role="menuitem"
      {...props}
      className={cn(
        "ui-popover-item gap-2.5 focus-visible:bg-zinc-800/70 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-zinc-600 disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
    />
  );
}
