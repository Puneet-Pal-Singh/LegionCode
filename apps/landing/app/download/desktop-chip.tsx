import LegionCodeMark from "@/components/logo/legioncode-mark";

// The same isometric projection as the agent selector, with a socket below the chip.
export default function DesktopChip() {
  return (
    <svg aria-hidden="true" viewBox="0 0 560 420" className="w-full">
      <defs>
        <radialGradient id="light">
          <stop stopColor="#619dff" stopOpacity=".72" />
          <stop offset="1" stopColor="#336cee" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="face" x2=".8" y2="1">
          <stop stopColor="#34373e" />
          <stop offset=".6" stopColor="#101115" />
          <stop offset="1" stopColor="#1c2028" />
        </linearGradient>
        <linearGradient id="metal">
          <stop stopColor="#565c68" />
          <stop offset=".04" stopColor="#262c3a" />
          <stop offset=".46" stopColor="#454c59" />
          <stop offset=".5" stopColor="#8b919c" />
          <stop offset=".54" stopColor="#212633" />
          <stop offset=".96" stopColor="#111319" />
          <stop offset="1" stopColor="#555b67" />
        </linearGradient>
        <rect
          id="die"
          width="234"
          height="234"
          x="-117"
          y="-117"
          rx="43"
          transform="matrix(.92 .55 -.92 .55 280 164)"
        />
        <radialGradient id="fade">
          <stop offset=".44" stopColor="white" />
          <stop offset="1" />
        </radialGradient>
        <mask id="edge">
          <rect width="560" height="420" fill="url(#fade)" />
        </mask>
      </defs>
      <g mask="url(#edge)">
        {[1, -1].map((side) => (
          <g
            key={side}
            transform={side === 1 ? "" : "translate(560 0) scale(-1 1)"}
          >
            {Array.from({ length: 13 }, (_, index) => (
              <g key={index} transform={`translate(0 ${index * 23})`}>
                <path d="M-20 -30L280 150M-20 362L280 182" stroke="#222938" />
                <circle
                  cx={90 + (index % 3) * 38}
                  cy={36 + (index % 3) * 22.8}
                  r="2"
                  fill="#516280"
                />
              </g>
            ))}
          </g>
        ))}
      </g>
      <ellipse cx="280" cy="224" rx="265" ry="170" fill="url(#light)" />
      <use href="#die" y="74" stroke="#496499" strokeWidth="2" fill="#0b0e17" />
      <use href="#die" y="67" stroke="#83b6ff" strokeWidth="2" fill="#162d52" />
      <use href="#die" y="55" stroke="#acdbff" strokeWidth="2" fill="#5799ff" />
      <g className="desktop-chip">
        {Array.from({ length: 13 }, (_, i) => (
          <use key={i} href="#die" y={26 - i * 2} fill="url(#metal)" />
        ))}
        <use href="#die" stroke="#a6aebb" strokeWidth="2" fill="url(#face)" />
        <use
          href="#die"
          transform="translate(14 8.2) scale(.95)"
          stroke="#ffffff23"
          fill="none"
        />
        <g transform="matrix(.92 .55 -.92 .55 280 164)">
          <LegionCodeMark
            x="-66"
            y="-66"
            width="132"
            height="132"
            className="text-white"
          />
        </g>
      </g>
    </svg>
  );
}
