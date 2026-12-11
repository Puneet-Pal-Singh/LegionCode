import { motion } from "framer-motion";
import { PanelLeft, PanelRight } from "lucide-react";
import type { Ref } from "react";

export function WorkspaceSidebarToggle({
  side,
  expanded,
  label,
  onClick,
  buttonRef,
}: {
  side: "left" | "right";
  expanded: boolean;
  label: string;
  onClick?: () => void;
  buttonRef?: Ref<HTMLButtonElement>;
}) {
  const compact = side === "left";
  const Icon = compact ? PanelLeft : PanelRight;
  const button = (
    <motion.button
      type="button"
      ref={buttonRef}
      onClick={onClick}
      disabled={!onClick}
      aria-label={label}
      aria-expanded={expanded}
      title={label}
      whileHover={expanded ? undefined : { scale: 1.05 }}
      whileTap={expanded ? undefined : { scale: 0.95 }}
      className={`rounded-md transition-colors disabled:cursor-not-allowed disabled:hover:bg-transparent ${
        compact ? "grid size-[24px] place-items-center" : "p-1.5"
      } ${
        expanded
          ? "bg-zinc-800 text-white disabled:text-zinc-700"
          : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200 disabled:text-zinc-600"
      }`}
    >
      <Icon size={compact ? 14 : 17} aria-hidden="true" />
    </motion.button>
  );

  return expanded ? (
    button
  ) : (
    <div className="flex shrink-0 items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950/70 p-0.5">
      {button}
    </div>
  );
}
