// Reserve room for visual input before compaction. Encoded byte length
// is unrelated to the number of visual tokens consumed by the provider.
export const IMAGE_CONTEXT_RESERVE_TOKENS = 4_096;

// The gateway also uses its estimate for costs when provider usage is missing.
// Keep the existing usage estimate independent of the larger context reserve.
export const ESTIMATED_IMAGE_USAGE_TOKENS = 1_105;
