import {
  ArrowRight,
  CheckCircle2,
  CircleDashed,
  GitBranch,
  LockKeyhole,
  ShieldQuestion,
} from "lucide-react";

// The landscape lives inside the Cloud illustration, behind the browser window.
function DesktopWallpaperBackground() {
  return (
    <svg
      aria-hidden="true"
      className="absolute inset-0 h-full w-full"
      viewBox="0 0 720 500"
      preserveAspectRatio="xMidYMid slice"
    >
      <defs>
        <filter id="paper">
          <feTurbulence
            type="fractalNoise"
            baseFrequency=".53"
            numOctaves="3"
            stitchTiles="stitch"
          />
        </filter>
        <path
          id="fir"
          d="M0 0l-5 14 3-1-6 12 5-2-8 14 8-3-10 16h26L4 34l7 3-8-14 6 2-7-13 4 2Z"
        />
      </defs>
      <path fill="#95adc1" d="M0 0h720v500H0z" />
      <circle className="cloud-sun" fill="#ffefd3" cx="513" cy="105" r="55" />
      <path
        fill="#e6e4d9"
        d="M0 60q52-30 86 8 20-1 33 16 50-11 62 19l120 6H0zm720 11q-26-14-46 4-35-5-47 16l-96 6h189zM0 128h539l-104-6q-18-11-33-5-22-13-27-3l-45 4H0z"
      />
      <g className="cloud-peaks">
        <path
          fill="#738da5"
          d="M0 135l68 34 64-20 20 3 91-55 30 6 36-15 39 21 14-7 89 55 116 21 101-55 52 16v370H0Z"
        />
        <path
          fill="#e5e3da"
          d="M168 142l75-45 30 6 36-15 39 21 14-7 56 35-49-21-4 11-26-13 12 18-38-18-12-14-63 29 13-20Z"
        />
      </g>
      <path
        fill="#526e84"
        d="M0 107l40 12 16 14 27 5 40 30 36 5 8 10 121 24 50-10 139-13 91-34 26-1 126-48v399H0Z"
      />
      <path
        fill="#29465d"
        d="M0 185l50-10 102 33 157 35 198-38 83-21 80-42 50-8v366H0Z"
      />
      <path fill="#132c40" d="M0 192l173 120 379-42 168-100v330H0Z" />
      {Array.from({ length: 83 }, (_, i) => {
        const x = i * 9;
        const y = 170 + Math.min(x, 720 - x) * 0.6 + Math.sin(i * 22) * 16;
        return (
          <use
            key={i}
            href="#fir"
            transform={`translate(${x} ${y}) scale(${1 + Math.cos(i * 53) * 0.35})`}
            fill="#132c40"
          />
        );
      })}
      <path d="M0 0h720v500H0z" filter="url(#paper)" opacity=".26" />
    </svg>
  );
}

const jobs = [
  {
    Icon: CircleDashed,
    task: "Live incident timeline",
    branch: "feat/live-incidents",
    status: "Running",
    color: "text-blue-400",
  },
  {
    Icon: ShieldQuestion,
    task: "Partition audit events",
    branch: "db/partition-events",
    status: "Needs approval",
    color: "text-amber-300",
  },
  {
    Icon: CheckCircle2,
    task: "Regional failover",
    branch: "edge/failover",
    status: "Ready for review",
    color: "text-emerald-400",
  },
];

export default function CloudSection() {
  return (
    <section
      id="cloud"
      className="grid scroll-mt-14 items-center gap-10 border-t border-white/10 py-16 lg:grid-cols-[1.35fr_1fr] lg:gap-20 lg:py-28"
    >
      <div className="lg:order-last">
        <h2 className="text-4xl font-medium tracking-[-0.05em] text-white sm:text-5xl">
          LegionCode Cloud
        </h2>
        <p className="mt-6 max-w-lg text-lg leading-relaxed text-zinc-300">
          Give each agent its own sandbox. Run a database migration in one,
          build the dashboard in another and keep both running when you close
          your laptop.
        </p>
        <p className="mt-4 max-w-lg leading-relaxed text-zinc-400">
          Start from a GitHub branch. Open the same chat in your browser to
          approve a command, change direction or review the patch.
        </p>
        <a
          href="/cloud/"
          className="mt-7 inline-flex items-center gap-2 rounded-full bg-white px-5 py-3 text-sm font-medium text-black hover:bg-zinc-200"
        >
          Get started with Cloud <ArrowRight size={15} />
        </a>
      </div>
      <CloudWindow />
    </section>
  );
}

export function CloudWindow() {
  return (
    <div className="cloud-landscape relative isolate flex min-h-[390px] items-end justify-center overflow-clip rounded-2xl px-[6%] pt-36 sm:min-h-[460px]">
      <DesktopWallpaperBackground />
      <div className="cloud-window relative w-full max-w-[510px] overflow-hidden rounded-t-xl border border-b-0 border-white/20 bg-[#0c0c0e] text-sm shadow-2xl">
        <div className="flex items-center gap-1.5 border-b border-white/10 bg-zinc-900 px-4 py-2">
          <span className="size-2.5 rounded-full bg-[#ff5f57]" />
          <span className="size-2.5 rounded-full bg-[#febc2e]" />
          <span className="size-2.5 rounded-full bg-[#28c840]" />
          <div className="mx-auto flex w-2/3 items-center justify-center gap-1.5 rounded-md bg-black/40 py-1 text-[11px] text-zinc-400 sm:mr-[17%]">
            <LockKeyhole size={11} />
            legioncode.dev/agents
          </div>
        </div>
        <div className="px-4 pt-5 pb-3 sm:px-6">
          <p className="mb-3 font-medium text-white">Activity</p>
          {jobs.map(({ Icon, task, branch, status, color }) => (
            <div
              key={branch}
              className="flex items-center gap-3 border-t border-white/10 py-4"
            >
              <Icon className={`${color} shrink-0`} size={17} />
              <div>
                <p className="text-[13px] text-white sm:text-sm">{task}</p>
                <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-zinc-400">
                  <GitBranch size={12} />
                  {branch}
                  <span className="sm:hidden"> / {status}</span>
                </div>
              </div>
              <span className="ml-auto hidden text-xs text-zinc-400 sm:block">
                {status}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
