import { ArrowUpRight, GitBranch } from "lucide-react";

const branches = [
  {
    name: "feat/traffic",
    label: "Traffic explorer",
    color: "#8ebaff",
    commits: [160, 260],
  },
  {
    name: "main",
    label: "Your editor",
    color: "#d4d4d8",
    commits: [60, 160, 260],
  },
  {
    name: "fix/reconnect",
    label: "Connection fix",
    color: "#bca5ff",
    commits: [260],
  },
];

function BranchGraph() {
  return (
    <figure
      aria-label="Two agent worktrees branching off your main checkout"
      className="flex items-stretch gap-5 sm:gap-8"
    >
      <svg
        aria-hidden="true"
        className="h-48 w-0 min-w-0 flex-1 overflow-visible sm:h-60"
      >
        <defs>
          <pattern
            id="commit-grid"
            width="20"
            height="20"
            patternUnits="userSpaceOnUse"
          >
            <circle cx="10" cy="10" r="1" fill="#252529" />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill="url(#commit-grid)" />
        <svg
          viewBox="0 0 380 240"
          preserveAspectRatio="none"
          strokeWidth="2"
          fill="none"
        >
          <path d="M0 120H380" stroke="#71717a" />
          <path
            d="M60 120C120 120 100 40 160 40H380"
            stroke={branches[0].color}
          />
          <path
            d="M160 120C220 120 200 200 260 200H380"
            stroke={branches[2].color}
          />
        </svg>
        {branches.map(({ name, color, commits }, i) => (
          <g
            key={name}
            style={{
              transform: `translateY(${((i + 0.5) * 100) / branches.length}%)`,
            }}
            stroke={color}
            strokeWidth="2"
          >
            {commits.map((x) => (
              <circle key={x} cx={`${x / 3.8}%`} r="5" fill="black" />
            ))}
            <circle cx="100%" r="7" fill="black" />
            <circle cx="100%" r="3" fill={color} stroke="none" />
          </g>
        ))}
      </svg>
      <figcaption className="grid w-32 shrink-0 grid-rows-3 sm:w-44">
        {branches.map(({ name, label, color }) => (
          <div
            key={name}
            className="flex flex-col justify-center gap-1 py-2 sm:gap-1.5"
          >
            <span className="text-sm font-medium tracking-tight text-white sm:text-lg">
              {label}
            </span>
            <span
              className="flex items-center gap-1.5 font-mono text-[11px] sm:text-sm"
              style={{ color }}
            >
              <GitBranch size={14} /> {name}
            </span>
          </div>
        ))}
      </figcaption>
    </figure>
  );
}

export default function Worktrees() {
  return (
    <section
      id="worktrees"
      className="grid grid-cols-1 scroll-mt-16 items-center gap-8 border-t border-white/10 py-16 lg:grid-cols-2 lg:gap-14 lg:py-24"
    >
      <div>
        <h2 className="text-balance text-4xl font-medium leading-[1.06] tracking-[-0.05em] text-white sm:text-5xl">
          Isolated Git worktrees
        </h2>
        <p className="mt-5 max-w-lg text-lg leading-relaxed text-zinc-400">
          Have one agent build the traffic explorer while another fixes a
          connection bug. Each works on its own branch in a separate folder,
          leaving your edits on{" "}
          <code className="font-mono text-base text-zinc-200">main</code>{" "}
          untouched.
        </p>
        <a
          className="mt-6 inline-flex items-center gap-1 text-sm text-white hover:underline"
          href="/docs/parallel-tasks/#use-git-worktrees-on-your-mac"
        >
          Set up worktrees on your Mac <ArrowUpRight size={15} />
        </a>
      </div>
      <BranchGraph />
    </section>
  );
}
