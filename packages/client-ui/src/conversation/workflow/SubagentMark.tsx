// The same child keeps its silhouette and tint through every status and replay.
const shapes = [
  [3, "#63dabb", "M14 15C7 12 9 6 14 1C19 6 21 12 14 15Z"],
  [8, "#f1aa50", "M14 15L8 7L10 1H18L20 7Z"],
  [4, "#65aafa", "M14 14C5 19 1 10 6 5C12-1 19 7 14 14Z"],
  [6, "#df6695", "M14 15C5 8 12 1 14 1S23 8 14 15Z"],
  [8, "#8ccd69", "M14 14Q7 8 14 1Q21 8 14 14Z"],
  [4, "#bda3d9", "M9 14V7L12 2H16L19 7V14Z"],
  [4, "#e99d54", "M14 14L3 9Q2 0 14 5L18 12Z"],
  [4, "#aa81df", "M14 17L8 8L14 1L20 8Z"],
  [2, "#53c1d0", "M14 18L4 3Q14 0 24 3Z"],
] as const;

export function SubagentMark({ name, size = 16 }: { name: string; size?: number }) {
  let hash = 0;
  for (const ch of name) hash = (Math.imul(hash, 31) + ch.charCodeAt(0)) >>> 0;
  const index = name === "parent" ? 3 : hash % shapes.length;
  const [count, color, path] = shapes[index]!;
  return (
    <svg aria-hidden="true" className="shrink-0" viewBox="0 0 28 28" width={size} height={size}
      fill={color} stroke="#000" strokeWidth="0.8" strokeOpacity="0.42" strokeLinejoin="round">
      {Array.from({ length: count }, (_, i) => (
        <path key={i} d={path} transform={`rotate(${360 * i / count} 14 14)`} fillOpacity={i % 2 ? 0.8 : 0.95} />
      ))}
      {index === 7 && <g fill="#c28dff">
        <circle cx="14" cy="4.5" r="3" />
        <circle cx="14" cy="23.5" r="3" />
      </g>}
      <circle cx="14" cy="14" r={count === 3 || index === 7 ? 4.5 : 3} fillOpacity=".9" />
    </svg>
  );
}
