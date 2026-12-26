export const localMachine = "Alex's MacBook Pro";

export type RunStatus =
  | "Ready for review"
  | "Needs approval"
  | "Running"
  | "Stopped";

export interface DemoTask {
  preview?: "traffic" | "incidents";
  agent: "Codex" | "Claude Code" | "LegionCode" | "Antigravity";
  initialStatus: RunStatus;
  project: string;
  title: string;
  time: string;
  location: "Cloud" | typeof localMachine;
  prompt: string;
  summary: string;
  command: string;
  output: string[];
  branch: string;
  files: Record<string, string[]>;
}

export const tasks: DemoTask[] = [
  {
    preview: "traffic",
    project: "atlas",
    title: "Regional traffic explorer",
    agent: "Codex",
    initialStatus: "Ready for review",
    time: "18m 42s",
    location: localMachine,
    branch: "feat/traffic",
    prompt:
      "Build a traffic explorer for the on-call team. Let us compare regions over a day, a week, or a month and drill into a single region. Keep the raw events off the client.",
    summary:
      "The traffic explorer is running on port 3000. ClickHouse now groups requests by region before sending the chart data to the browser. Select a region to see its traffic. The totals for all three time ranges matched the raw logs.",
    command: "pnpm verify:traffic",
    output: [
      "Comparing regional rollups with request logs",
      "24h    2,482,109 requests   matched",
      " 7d   15,603,221 requests   matched",
      "30d   62,491,020 requests   matched",
      "3 ranges verified",
    ],
    files: {
      "db/traffic.sql": [
        "-SELECT *",
        "+SELECT region,",
        "+  toStartOfInterval(ts, toIntervalMinute({bucket:UInt32})) AS time,",
        "+  count() AS requests",
        " FROM requests",
        " WHERE ts >= {start:DateTime}",
        "+GROUP BY region, time",
        "+ORDER BY time",
      ],
      "src/api/traffic.ts": [
        "-export function useTraffic() {",
        "-  return useQuery(['traffic'], fetchAll)",
        "+export function useTraffic(range: Range) {",
        "+  return useQuery(['traffic', range], () =>",
        "+    fetchRollups({ range, group: 'region' }))",
        " }",
      ],
      "src/routes/traffic.tsx": [
        " export function Traffic() {",
        "-  const data = useTraffic()",
        "+  const [range, setRange] = useState('24h')",
        "+  const [region, select] = useState(null)",
        "+  const data = useTraffic(range)",
        "   return (",
        "     <section>",
        "-      <Chart data={data} />",
        "+      <RangePicker value={range}",
        "+        onChange={setRange} />",
        "+      <RegionChart data={data} region={region} />",
        "+      <Legend data={data} onSelect={select} />",
        "     </section>",
        "   )",
        " }",
      ],
    },
  },
  {
    project: "atlas",
    title: "Live incident timeline",
    preview: "incidents",
    agent: "LegionCode",
    initialStatus: "Running",
    time: "26m 15s",
    location: "Cloud",
    branch: "feat/live-incidents",
    prompt:
      "Replace polling on the incident timeline with a live event stream. A responder who loses Wi-Fi should see everything they missed when they reconnect, in order and without duplicates.",
    summary:
      "The timeline now streams events and resumes from the last ID the browser received. I took one session offline during a replay, then reconnected it. Both sessions ended with the same 412 events in order, with no duplicates.",
    command: "pnpm incidents:replay --disconnect-at 180",
    output: [
      "Opening the incident stream…",
      "Reader paused at event 180",
      "Resumed from event 181",
      "412 events delivered, 0 missing, 0 duplicates",
    ],
    files: {
      "api/incidents/stream.ts": [
        "+const after = req.headers.get('Last-Event-ID')",
        "+for await (const event of tail(incident, after)) {",
        "+  await stream.send({",
        "+    id: event.id, data: JSON.stringify(event)",
        "+  })",
        "+}",
      ],
      "src/hooks/timeline.ts": [
        "-const timer = setInterval(refresh, 5000)",
        "-return () => clearInterval(timer)",
        "+const feed = new EventSource(url)",
        "+feed.onmessage = ({ data }) => {",
        "+  const event = JSON.parse(data)",
        "+  timeline.set(event.id, event)",
        "+}",
        "+return () => feed.close()",
      ],
    },
  },
  {
    project: "atlas",
    title: "Partition audit events",
    agent: "Claude Code",
    initialStatus: "Needs approval",
    time: "41m 09s",
    location: "Cloud",
    branch: "db/partition-events",
    prompt:
      "Move the Postgres audit log to monthly partitions without pausing writes. Backfill in batches, check for missing events, and leave the final cutover for me.",
    summary:
      "The backfill now copies audit events into monthly partitions and mirrors new inserts while it runs. I restarted the staging copy twice and verified that every event arrived exactly once. Reads still use the original table until you switch them over.",
    command: "pnpm db:verify --schema staging",
    output: [
      "12 monthly partitions checked",
      "Missing event IDs    0",
      "Duplicate IDs        0",
      "Read target          audit_events",
    ],
    files: {
      "db/partition.sql": [
        "+CREATE TABLE audit_v2 (",
        "+  LIKE audit_events INCLUDING DEFAULTS,",
        "+  PRIMARY KEY (created_at, id)",
        "+) PARTITION BY RANGE (created_at);",
        "+CREATE TRIGGER mirror_insert",
        "+  AFTER INSERT ON audit_events",
        "+  FOR EACH ROW EXECUTE FUNCTION mirror_event();",
      ],
      "scripts/backfill.ts": [
        "+for await (const batch of batches({ size: 5000 })) {",
        "+  await db.transaction(async tx => {",
        "+    await copyEvents(tx, batch, { skipExisting: true })",
        "+    await saveCursor(tx, batch.lastId)",
        "+  })",
        "+}",
      ],
    },
  },
  {
    project: "gateway",
    title: "Regional failover",
    agent: "Antigravity",
    initialStatus: "Ready for review",
    time: "32m 18s",
    location: "Cloud",
    branch: "edge/failover",
    prompt:
      "Route reads to the nearest healthy region during an outage. Keep writes on the primary and make sure a flapping health check can’t shift all the traffic back at once.",
    summary:
      "Reads now fail over to the nearest healthy replica. A recovering region needs three successful probes before traffic gradually returns. I replayed the Frankfurt outage with intermittent failures. All writes stayed on the primary.",
    command: "pnpm replay --incident fra-02",
    output: [
      "fra-02 unhealthy → ams-01",
      "3 consecutive probes passed",
      "Traffic recovery   10% → 50% → 100%",
      "Writes routed to replicas   0",
    ],
    files: {
      "edge/router.ts": [
        "-return nearest(request)",
        "+if (!isRead(request)) return primary",
        "+const replicas = pool.filter(isReady)",
        "+return weightedNearest(request, replicas) ?? primary",
      ],
      "edge/health.ts": [
        "-return node.online",
        "+return node.successfulProbes >= 3",
      ],
    },
  },
  {
    project: "gateway",
    title: "Webhook delivery ledger",
    agent: "LegionCode",
    initialStatus: "Ready for review",
    time: "23m 57s",
    location: localMachine,
    branch: "feat/delivery-ledger",
    prompt:
      "We charged a customer twice after the worker restarted. Reproduce the crash between charging the card and acknowledging the webhook, then make redelivery safe across workers.",
    summary:
      "The worker lost its record of the charge when it restarted. Workers now reuse a payment key across retries and record the result in Postgres. I stopped one worker just after the charge and replayed the webhook on another. The processor returned the original charge.",
    command: "pnpm replay:payment --crash-after charge",
    output: [
      "Delivery 0182 accepted by worker 1",
      "Connection lost before acknowledgement",
      "Worker 2 recovered charge ch_048",
      "2 deliveries, 1 charge",
    ],
    files: {
      "workers/payments.ts": [
        "-await charge(event.amount)",
        "+const key = deliveryKey(event)",
        "+const result = await charge(event.amount, {",
        "+  idempotencyKey: key,",
        "+})",
        "+await ledger.recordOnce(key, result.id)",
        " await ack(event)",
      ],
      "db/deliveries.sql": [
        "+CREATE TABLE deliveries (",
        "+  delivery_key text PRIMARY KEY,",
        "+  charge_id text NOT NULL,",
        "+  received_at timestamptz DEFAULT now()",
        "+);",
      ],
    },
  },
];
