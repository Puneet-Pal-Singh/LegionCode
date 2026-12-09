import { ChevronRight } from "lucide-react";
import { useLayoutEffect, useRef } from "react";

export function FileBreadcrumbs({ path, workspaceName, scrollable = false }: {
  path: string;
  workspaceName?: string;
  scrollable?: boolean;
}) {
  const container = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (scrollable && container.current) {
      container.current.scrollLeft = container.current.scrollWidth;
    }
  }, [path, workspaceName, scrollable]);

  const segments = path.split("/").filter(Boolean);
  if (workspaceName) segments.unshift(workspaceName);

  return (
    <div
      ref={container}
      className={`flex min-w-0 flex-1 items-center text-xs text-zinc-500 ${scrollable ? "overflow-x-auto [scrollbar-width:none]" : "overflow-hidden"}`}
      title={path}
      tabIndex={scrollable ? 0 : undefined}
      role={scrollable ? "group" : undefined}
      aria-label={scrollable ? "File path" : undefined}
    >
      {segments.length === 0 ? (
        <span className="px-1 text-zinc-300">/</span>
      ) : null}
      {segments.map((segment, index) => (
        <div key={`${segment}:${index}`} className={`flex items-center ${scrollable ? "shrink-0 whitespace-nowrap" : "min-w-0"}`}>
          {index > 0 ? (
            <ChevronRight size={13} className="mx-0.5 shrink-0" />
          ) : null}
          <span
            className={
              index === segments.length - 1
                ? "truncate text-zinc-200"
                : "truncate"
            }
          >
            {segment}
          </span>
        </div>
      ))}
    </div>
  );
}
