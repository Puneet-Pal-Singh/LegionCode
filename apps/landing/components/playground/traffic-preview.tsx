import { useState } from "react";
import { ArrowUpRight, LockKeyhole, Radio } from "lucide-react";

const periods = {
  "24h": {
    total: "2,482,109",
    delta: "14.2",
    shares: [51, 31, 18],
    times: ["00:00", "06:00", "12:00", "18:00", "24:00"],
    values: [
      16, 18, 15, 18, 22, 35, 27, 30, 26, 29, 35, 31, 38, 45, 35, 38, 51, 42,
      44, 47, 64, 57, 51, 60, 55, 68, 72, 57, 59, 53, 58, 47, 46, 54, 63, 59,
      68, 61, 67, 78, 65, 72, 66, 80, 76, 86, 75, 84, 90,
    ],
  },
  "7d": {
    total: "15,603,221",
    delta: "9.8",
    shares: [47, 34, 19],
    times: ["Mon", "Wed", "Fri", "Sun"],
    values: [
      22, 28, 49, 31, 36, 32, 52, 62, 49, 25, 32, 49, 66, 73, 64, 38, 43, 52,
      57, 40, 29, 50, 67, 77, 47, 42, 49, 72, 83, 84, 60, 47, 50, 59, 80, 91,
      76, 65, 52, 60, 73, 75, 87, 84,
    ],
  },
  "30d": {
    total: "62,491,020",
    delta: "21.5",
    shares: [43, 35, 22],
    times: ["1", "8", "15", "22", "30"],
    values: [
      11, 18, 21, 20, 32, 17, 29, 25, 31, 42, 35, 31, 42, 63, 45, 52, 46, 59,
      74, 69, 61, 64, 70, 78, 62, 81, 68, 79, 85, 90,
    ],
  },
};

const regions = ["North America", "Europe", "Asia Pacific"];
const colors = ["#376bfd", "#72afff", "#c6ddff"];

export default function TrafficPreview() {
  const [period, setPeriod] = useState<keyof typeof periods>("24h");
  const [region, select] = useState<number | null>(null);
  const { values, total, delta, times, shares } = periods[period];
  const count = Number(total.replaceAll(",", ""));
  const counts = shares.map((share) => Math.round((count * share) / 100));
  counts[2] = count - counts[0] - counts[1];
  return (
    <div className="h-full overflow-y-auto bg-[#0c0c0e]">
      <div className="flex items-center gap-2 border-b border-white/10 px-4 py-2 text-xs text-zinc-400">
        <LockKeyhole size={12} /> localhost:3000/traffic
      </div>
      <div className="mx-auto max-w-xl px-5 py-7 sm:px-7">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="flex items-center gap-2 text-base font-medium text-white">
            <Radio size={18} /> Traffic
          </h3>
          <div className="flex rounded-lg bg-white/5 p-0.5">
            {(Object.keys(periods) as (keyof typeof periods)[]).map((key) => (
              <button
                key={key}
                aria-pressed={period === key}
                onClick={() => setPeriod(key)}
                className="rounded-md px-2 py-1 text-xs text-zinc-400 hover:text-white aria-pressed:bg-white/10 aria-pressed:text-white"
              >
                {key}
              </button>
            ))}
          </div>
        </div>
        <p className="mt-7 text-xs text-zinc-400">
          {region === null ? "All requests" : regions[region]}
        </p>
        <div className="mt-1 flex items-center gap-3 text-[30px] font-medium tracking-tight text-white">
          {region === null ? total : counts[region].toLocaleString("en-US")}
          {region === null ? (
            <span className="flex items-center text-xs tracking-normal text-emerald-400">
              <ArrowUpRight size={14} />
              {delta}%
            </span>
          ) : (
            <button
              onClick={() => select(null)}
              className="text-xs tracking-normal text-zinc-300 hover:text-white"
            >
              Show all
            </button>
          )}
        </div>
        <svg
          className="mt-5 h-44 w-full lg:h-56"
          role="img"
          aria-label={`Requests over ${period} ${region === null ? "by region" : "in " + regions[region]}`}
          viewBox="0 0 400 130"
          preserveAspectRatio="none"
        >
          {[0, 30, 60, 90, 120].map((y) => (
            <path
              key={y}
              d={`M0 ${y + 4}H400`}
              stroke="#29292c"
              strokeDasharray="3 4"
            />
          ))}
          {values.map((v, i) => {
            const x = (i * 400) / values.length;
            const width = 400 / values.length - 2;
            const h = v * 1.24;
            let y = 124;
            return (
              <g key={i}>
                {shares.map((share, index) => {
                  if (region !== null && region !== index) return null;
                  const height = (h * share) / 100;
                  y -= height;
                  return (
                    <rect
                      key={index}
                      x={x}
                      y={y}
                      width={width}
                      height={height}
                      fill={colors[index]}
                    />
                  );
                })}
              </g>
            );
          })}
        </svg>
        <div className="flex justify-between text-[11px] text-zinc-500">
          {times.map((t) => (
            <span key={t}>{t}</span>
          ))}
        </div>
        <div className="mt-6 text-xs">
          {regions.map((name, i) => (
            <button
              key={name}
              onClick={() => select(region === i ? null : i)}
              aria-pressed={region === i}
              className="flex items-center w-full gap-2 border-t border-white/10 px-2 py-4 hover:bg-white/5 aria-pressed:bg-white/10"
            >
              <span
                className="size-2 rounded-sm"
                style={{
                  backgroundColor: colors[i],
                }}
              />
              {name}
              <span className="ml-auto tabular-nums">
                {counts[i].toLocaleString("en-US")}
              </span>
              <span className="w-10 text-right tabular-nums text-zinc-400">
                {shares[i]}%
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
