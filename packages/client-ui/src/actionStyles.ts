const ACTION_BUTTON =
  "inline-flex min-h-8 shrink-0 items-center justify-center gap-2 rounded-full px-3 text-[length:var(--lc-text-body)] font-medium outline-none focus-visible:ring-2 focus-visible:ring-zinc-300 focus-visible:ring-offset-2 focus-visible:ring-offset-black disabled:cursor-not-allowed disabled:opacity-50";

export const SECONDARY_BUTTON = `${ACTION_BUTTON} border border-white/10 bg-white/[0.025] hover:bg-white/10`;
export const PRIMARY_BUTTON = `${ACTION_BUTTON} bg-zinc-50 text-zinc-950 hover:bg-zinc-200`;
export const DANGER_BUTTON = `${ACTION_BUTTON} bg-rose-600 text-white hover:bg-rose-500`;
export const ICON_BUTTON =
  "inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-zinc-400 hover:bg-white/10 hover:text-zinc-100 focus-visible:outline-zinc-300 disabled:opacity-40 [&>svg]:shrink-0";
