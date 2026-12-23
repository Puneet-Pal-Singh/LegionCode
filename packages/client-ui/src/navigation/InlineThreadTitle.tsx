import { useLayoutEffect, useRef, useState } from "react";

export function InlineThreadTitle({ title, save, finish, sidebar }: {
  title: string;
  save(title: string): Promise<void>;
  finish(restoreFocus: boolean): void;
  sidebar?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const closing = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
    input.current?.select();
  }, []);

  async function commit(restoreFocus: boolean) {
    if (closing.current) return;
    closing.current = true;
    const next = input.current?.value.trim();
    if (!next || next === title) return finish(restoreFocus);
    setPending(true);
    setError("");
    try {
      await save(next);
      finish(restoreFocus && document.activeElement === input.current);
    } catch (cause) {
      closing.current = false;
      setPending(false);
      setError(cause instanceof Error ? cause.message : "Could not rename chat.");
      if (restoreFocus) input.current?.focus({ preventScroll: true });
    }
  }

  return <span className={sidebar ? "block min-w-0 flex-1" : "block w-[clamp(12rem,28vw,30rem)] max-w-full"}>
    <input ref={input} aria-label="Chat title" dir="auto" defaultValue={title} maxLength={80}
      className="h-[33px] w-full min-w-0 rounded-[10px] bg-white/10 px-2.5 text-zinc-100 outline-none ring-1 ring-inset ring-sky-500 read-only:opacity-60"
      readOnly={pending} aria-busy={pending} aria-invalid={Boolean(error)}
      onBlur={() => void commit(false)}
      onKeyDown={event => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing || closing.current) return;
        if (event.key === "Escape") {
          event.preventDefault();
          closing.current = true;
          finish(true);
        } else if (event.key === "Enter") {
          event.preventDefault();
          void commit(true);
        }
      }} />
    {error && <span role="alert" className="block truncate text-xs text-red-300" title={error}>{error}</span>}
  </span>;
}
