import { ArrowUpRight, Box, GitBranch, GlobeLock, KeyRound } from "lucide-react";
import { site } from "@/lib/site";

const controls = [
  {
    Icon: Box,
    title: "Local worktrees",
    copy: "Worktrees separate your files. They share your Mac, so check which commands an agent can run.",
    slug: "parallel-tasks",
  },
  {
    Icon: GitBranch,
    title: "Scoped GitHub access",
    copy: "Choose which repositories the GitHub app can access. Change or revoke that access from GitHub at any time.",
    slug: "repositories",
  },
  {
    Icon: KeyRound,
    title: "Encrypted Cloud keys",
    copy: "Cloud encrypts provider keys at rest. Once you save a key, the workspace shows only its fingerprint.",
    slug: "credentials",
  },
  {
    Icon: GlobeLock,
    title: "Network access",
    copy: "Choose which domains Cloud agents can reach, from package registries to your staging API.",
    slug: "permissions",
    anchor: "#cloud-network-access",
  },
];

function SecurityDial() {
  return (
    <svg
      aria-hidden="true"
      className="pointer-events-none absolute top-0 right-0 hidden h-[300px] w-[45%] md:block"
      viewBox="0 0 560 300"
      preserveAspectRatio="xMaxYMin slice"
    >
      <defs>
        <pattern
          id="security-grid"
          patternUnits="userSpaceOnUse"
          width="90"
          height="52"
        >
          <path
            d="M0 26h15L30 0h30l15 26h15M15 26l15 26h30l15-26"
            stroke="#1a1b1f"
            fill="none"
          />
        </pattern>
      </defs>
      <path
        fill="url(#security-grid)"
        d="M0 26h15L30 52l-15 26h90l15 26-15 26H75l-15 26 15 26h90l15 26h60l15 26h90l15 26h60l15 26h125V0H30L15 26Z"
      />
      <g transform="translate(394 67)" fill="none">
        <circle r="211" fill="#0c0d10" stroke="#24262a" />
        {[188, 166, 134, 98, 77].map((radius) => (
          <circle key={radius} r={radius} stroke="#25272d" />
        ))}
        {Array.from({ length: 120 }, (_, i) => (
          <path
            key={i}
            transform={`rotate(${i * 3})`}
            d={i % 5 === 0 ? "M0 169v15" : "M0 176v8"}
            stroke={i % 5 === 0 ? "#4e555f" : "#2c2e33"}
            strokeWidth="1.6"
          />
        ))}
        <circle r="152" stroke="#454b5b" strokeWidth="2" />
        <circle
          r="152"
          stroke="#659bff"
          strokeWidth="3"
          strokeLinecap="round"
          strokeDasharray="79 9 9 9 23 220"
          transform="rotate(102)"
        />
        <circle
          r="98"
          stroke="#9abaff"
          strokeDasharray="56 260"
          transform="rotate(42)"
        />
        <path
          stroke="#77869d"
          strokeWidth="2.5"
          d="M0-39c11 9 19 11 32 14V0c0 20-16 34-32 40C-16 34-32 20-32 0v-25C-19-28-11-30 0-39Z"
        />
        <path
          d="M-12 0l9 9L14-9"
          stroke="#a7c6ff"
          strokeWidth="3.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </g>
    </svg>
  );
}

export default function Security() {
  return (
    <section
      id="security"
      className="relative isolate scroll-mt-24 overflow-hidden rounded-2xl border border-white/10 bg-[#0c0d10] px-6 py-10 sm:p-10 lg:p-14"
    >
      <SecurityDial />
      <div className="relative md:w-[54%]">
        <h2 className="max-w-lg text-balance text-4xl font-medium leading-[1.06] tracking-[-0.05em] text-white sm:text-5xl">
          You control what agents can access
        </h2>
        <p className="mt-5 max-w-xl text-lg leading-relaxed text-zinc-400">
          Choose which repositories to share and when an agent needs permission.
          Your model provider receives the context you send, which can include
          source code.
        </p>
        <a
          href={site.githubUrl}
          className="mt-5 inline-flex items-center gap-2 text-sm text-white hover:underline"
        >
          View source on GitHub <ArrowUpRight size={15} />
        </a>
      </div>
      <div className="relative mt-12 grid gap-x-8 gap-y-9 sm:grid-cols-2 md:mt-20 lg:grid-cols-4">
        {controls.map(({ Icon, title, copy, slug, anchor = "" }) => (
          <a
            key={slug}
            href={`/docs/${slug}/${anchor}`}
            className="group border-t border-white/15 pt-6 hover:border-white/40"
          >
            <Icon className="text-zinc-300" size={22} strokeWidth={1.5} />
            <h3 className="mt-5 flex items-center gap-1 text-[17px] font-medium tracking-tight text-white">
              {title}
              <ArrowUpRight
                size={14}
                className="shrink-0 text-zinc-500 group-hover:text-white"
              />
            </h3>
            <p className="mt-3 text-[15px] leading-relaxed text-zinc-400">
              {copy}
            </p>
          </a>
        ))}
      </div>
    </section>
  );
}
