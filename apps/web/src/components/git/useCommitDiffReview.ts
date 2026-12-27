import { useCallback, useState } from "react";

export function useCommitDiffReview() {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [visited, setVisited] = useState(new Set<string>());
  const [pending, setPending] = useState(0);
  const toggle = (path: string) => {
    setVisited(previous => new Set(previous).add(path));
    setExpanded(previous => previous === path ? null : path);
  };
  // Each mounted diff holds one block until it loads or leaves the selection.
  const block = useCallback(() => {
    setPending(count => count + 1);
    return () => setPending(count => count - 1);
  }, []);
  return { expanded, visited, toggle, block, ready: pending === 0 };
}

export type DiffReview = ReturnType<typeof useCommitDiffReview>;
