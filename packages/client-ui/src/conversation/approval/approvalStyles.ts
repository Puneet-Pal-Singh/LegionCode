export const REQUEST_PANEL =
  "mx-auto mb-2 flex max-h-[min(46dvh,30rem)] w-full min-w-0 max-w-4xl flex-col gap-3 overflow-y-auto overscroll-contain rounded-[22px] border border-white/10 bg-[#242424] p-3 text-sm text-zinc-100 sm:p-4";

export const REQUEST_BUTTON =
  "inline-flex min-h-9 shrink-0 items-center justify-center gap-2 rounded-full px-3 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-sky-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#242424] disabled:cursor-not-allowed disabled:opacity-50";

export const SECONDARY_BUTTON = `${REQUEST_BUTTON} border border-white/10 bg-white/[0.025] hover:bg-white/10`;
export const PRIMARY_BUTTON = `${REQUEST_BUTTON} bg-zinc-50 text-zinc-950 hover:bg-zinc-200`;
export const ICON_BUTTON = `${REQUEST_BUTTON} min-h-7 w-7 px-0 text-zinc-400 hover:bg-white/10 hover:text-zinc-100`;
