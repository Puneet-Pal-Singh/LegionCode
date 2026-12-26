type CatalogItem = { id: string; releasedAt?: string };

// Older caches and some providers carry only model IDs. Treat a snapshot
// suffix as a tie-breaker within a generation, never as its version number.
function orderKey<T extends CatalogItem>(model: T) {
  const id = model.id.split("/").at(-1) ?? model.id;
  const snapshot = id.match(/(?:^|[-_])(20\d\d)[-_]?(\d\d)[-_]?(\d\d)(?:$|[-_])/);
  const version = id.replace(snapshot?.[0] ?? "", "")
    .match(/(?:^|[._-]|[a-z])v?(\d{1,2})(?:[.-](\d{1,2}))?(?!\d|[bkm]\b)/i);
  return {
    model,
    released: Date.parse(model.releasedAt ?? "") || 0,
    major: Number(version?.[1] ?? -1),
    minor: Number(version?.[2] ?? 0),
    snapshot: snapshot ? Number(snapshot.slice(1).join("")) : 0,
  };
}

/** Sort a copy so presentation never changes the host's default selection. */
export function newestModelsFirst<T extends CatalogItem>(models: readonly T[]): T[] {
  return models.map(orderKey).sort((a, b) =>
    b.released - a.released || b.major - a.major || b.minor - a.minor ||
    b.snapshot - a.snapshot,
  ).map(item => item.model);
}
