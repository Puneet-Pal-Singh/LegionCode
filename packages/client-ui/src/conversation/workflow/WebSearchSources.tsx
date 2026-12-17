import type { WorkflowItem } from "@legioncode/sdk";
import { ArrowUpRight } from "lucide-react";

function snippetPreview(snippet: string) {
  return snippet.replace(/^#{1,6} [^\n]*\n+/, "").trim() || snippet;
}

export function WebSearchSources({
  results,
}: {
  results: NonNullable<WorkflowItem["webSearchResults"]>;
}) {
  if (!results.length) {
    return (
      <p className="ml-6 py-1 text-xs text-zinc-400">
        No matching pages found.
      </p>
    );
  }
  return (
    <ol
      aria-label="Web search sources"
      className="ml-6 mt-1 max-h-72 divide-y divide-zinc-800 overflow-y-auto pr-2"
    >
      {results.map((source, index) => (
        <li
          key={source.url}
          className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-2 py-2"
        >
          <span
            aria-hidden="true"
            className="text-right font-mono text-xs leading-5 text-zinc-500"
          >
            {index + 1}
          </span>
          <div className="min-w-0">
            <a
              href={source.url}
              data-conversation-link=""
              target="_blank"
              rel="noopener noreferrer"
              title={source.url}
              className="group/source block rounded-sm outline-offset-2 hover:text-emerald-300 focus-visible:outline focus-visible:outline-emerald-300"
            >
              <span className="flex items-center gap-2 text-xs leading-5 text-zinc-400">
                <span className="truncate">{new URL(source.url).hostname}</span>
                {source.published && (
                  <time className="shrink-0" dateTime={source.published}>
                    {source.published.slice(0, 10)}
                  </time>
                )}
                <ArrowUpRight
                  aria-hidden="true"
                  className="ml-auto size-3.5 shrink-0 text-zinc-500 group-hover/source:text-emerald-300"
                />
              </span>
              <bdi className="line-clamp-2 break-words text-sm text-zinc-200 group-hover/source:text-emerald-300">
                {source.title}
              </bdi>
            </a>
            {source.snippet && (
              <p
                dir="auto"
                className="mt-0.5 line-clamp-2 break-words text-xs leading-5 text-zinc-400"
              >
                {snippetPreview(source.snippet)}
              </p>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}
