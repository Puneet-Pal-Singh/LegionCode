// Only for validated JSON responses. Walk dense arrays directly so large
// thread and file lists need neither a serialized copy nor an array of keys.
export function samePollSnapshot(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false;
    for (let i = 0; i < left.length; i++) {
      if (!samePollSnapshot(left[i], right[i])) return false;
    }
    return true;
  }
  if (Array.isArray(right)) return false;
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  for (const key in a) {
    if (Object.hasOwn(a, key) && (!Object.hasOwn(b, key) || !samePollSnapshot(a[key], b[key]))) return false;
  }
  for (const key in b) {
    if (Object.hasOwn(b, key) && !Object.hasOwn(a, key)) return false;
  }
  return true;
}
