import { lazy, Suspense } from "react";
import type { Options } from "react-markdown";

const load = () => import("./RichMarkdown.js");
const RichMarkdown = lazy(load);

// Overlap parsing-library download with thread hydration or generation. A
// failed speculative load must not block the next on-demand import.
export function warmMarkdown(): void {
  void load().catch(() => {});
}

export function DeferredMarkdown(props: Options) {
  return (
    <Suspense fallback={<div aria-busy="true" aria-label="Loading formatted text" className="min-h-5" />}>
      <RichMarkdown {...props} />
    </Suspense>
  );
}
