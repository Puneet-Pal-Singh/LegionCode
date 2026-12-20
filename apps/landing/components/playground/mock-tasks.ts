export interface DemoTask {
  preview?: boolean;
  project: string;
  title: string;
  time: string;
  location: "Cloud" | "This computer";
  prompt: string;
  summary: string;
  command: string;
  branch: string;
  files: Record<string, string[]>;
}

export const tasks: DemoTask[] = [
  {
    preview: true,
    project: "atlas",
    title: "Break down traffic by region",
    time: "2m",
    location: "This computer",
    branch: "feat/regions",
    prompt:
      "Show traffic by region. Let me switch between the last 24 hours, 7 days and 30 days.",
    summary:
      "The chart now groups requests by region. Switching the time range updates the chart, total, and region breakdown together.",
    command: "pnpm build",
    files: {
      "src/routes/traffic.tsx": [
        " export function Traffic() {",
        "-  const data = useTraffic()",
        "+  const [range, setRange] = useState('24h')",
        "+  const data = useTraffic(range)",
        "   return (",
        "     <section>",
        "-      <Chart data={data} />",
        "+      <RangePicker value={range}",
        "+        onChange={setRange} />",
        "+      <RegionChart data={data} />",
        "     </section>",
        "   )",
        " }",
      ],
      "src/api/traffic.ts": [
        "-export function useTraffic() {",
        "-  return useQuery(['traffic'], fetchAll)",
        "+export function useTraffic(range: Range) {",
        "+  return useQuery(['traffic', range], () =>",
        "+    fetchTraffic({ range, group: 'region' }))",
        " }",
      ],
    },
  },
  {
    project: "atlas",
    title: "Cache the team directory",
    time: "6m",
    location: "Cloud",
    branch: "perf/directory",
    prompt:
      "Keep the team list cached for a minute so switching tabs doesn’t refetch it.",
    summary:
      "The directory now reuses the last response for 60 seconds. Changing teams still loads a fresh list.",
    command: "pnpm check-types",
    files: {
      "src/hooks/useTeam.ts": [
        " return useQuery({",
        "   queryKey: ['team', teamId],",
        "   queryFn: () => loadTeam(teamId),",
        "+  staleTime: 60_000,",
        " })",
      ],
    },
  },
  {
    project: "atlas",
    title: "Fix CSV exports",
    time: "14m",
    location: "Cloud",
    branch: "fix/csv",
    prompt:
      "Names with commas shift every column in the export. Fix quoting and preserve double quotes.",
    summary:
      "CSV values are now wrapped in quotes. Embedded quotes are doubled so each name stays in one column.",
    command: "pnpm lint",
    files: {
      "src/export/csv.ts": [
        " export function formatRow(row: string[]) {",
        "-  return row.join(',')",
        "+  return row.map(quote).join(',')",
        " }",
        "+",
        "+function quote(value: string) {",
        '+  return `"${value.replaceAll(\'"\', \'""\')}"`',
        "+}",
      ],
    },
  },
  {
    project: "gateway",
    title: "Retry rate-limited requests",
    time: "26m",
    location: "Cloud",
    branch: "fix/backoff",
    prompt: "Honor Retry-After on rate-limited GET requests. Retry once.",
    summary:
      "A GET that receives a 429 now waits for the delay in seconds before retrying once. Other responses return immediately.",
    command: "pnpm check-types",
    files: {
      "src/http/get.ts": [
        " export async function get(url: URL) {",
        "+  const res = await fetch(url)",
        "+  if (res.status !== 429) return res",
        "+  const delay = res.headers.get('Retry-After')",
        "+  if (!delay || !/^\\d+$/.test(delay)) return res",
        "+  await sleep(Number(delay) * 1000)",
        "   return fetch(url)",
        " }",
      ],
    },
  },
  {
    project: "gateway",
    title: "Document API limits",
    time: "1h",
    location: "This computer",
    branch: "docs/limits",
    prompt: "Explain how clients should handle a 429 response.",
    summary:
      "Added the response header and an example wait time to the rate limits guide.",
    command: "pnpm docs:build",
    files: {
      "docs/limits.md": [
        " ## Rate limits",
        "+",
        "+A 429 response includes a Retry-After header.",
        "+For example, Retry-After: 30 means you should",
        "+wait 30 seconds before sending another request.",
      ],
    },
  },
];
