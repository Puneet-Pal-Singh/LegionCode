import { ChevronRight } from "lucide-react";

export function FileBreadcrumbs({ path }: { path: string }) {
  const segments = path.split("/").filter(Boolean);
  const fileName = segments.at(-1) ?? "/";
  const folders = segments.slice(0, -1);

  return (
    <nav
      aria-label="File path"
      title={path}
      className="flex min-w-0 items-center gap-1 overflow-hidden rounded-md bg-zinc-800/45 px-2.5 py-1.5 text-xs text-zinc-400"
    >
      {folders.length > 2 ? <span aria-hidden="true">…</span> : null}
      {folders.slice(-2).map((folder, index) => (
        <span key={`${folder}:${index}`} className="flex min-w-0 items-center gap-1">
          <span className="truncate">{folder}</span>
          <ChevronRight size={12} className="shrink-0 text-zinc-500" aria-hidden="true" />
        </span>
      ))}
      <span aria-current="page" className="min-w-0 shrink-[0.35] truncate text-zinc-200">
        {fileName}
      </span>
    </nav>
  );
}
