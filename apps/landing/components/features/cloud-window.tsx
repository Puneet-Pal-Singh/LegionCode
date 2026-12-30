"use client";

import { useEffect, useRef, useState } from "react";
import {
  Box,
  CheckCircle2,
  GitBranch,
  Github,
  LoaderCircle,
  LockKeyhole,
  RotateCcw,
  ShieldQuestion,
  Terminal,
} from "lucide-react";
import CloudLandscape from "./cloud-landscape";
import "./cloud-section.css";

const tasks = [
  {
    name: "Live incident timeline",
    branch: "feat/live-incidents",
    command: "pnpm test",
    result: "12 tests passed",
  },
  {
    name: "Audit log filters",
    branch: "feat/audit-filters",
    command: "pnpm build",
    result: "Build passed",
  },
];

function CloudChat() {
  const [status, setStatus] = useState<"pending" | "running" | "passed">(
    "pending",
  );
  useEffect(() => {
    if (status !== "running") return;
    const timer = window.setTimeout(() => setStatus("passed"), 1500);
    return () => window.clearTimeout(timer);
  }, [status]);

  const task = tasks[0];
  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <p className="font-medium">{task.name}</p>
        <span className="hidden items-center gap-1 font-mono text-[11px] text-zinc-400 sm:flex">
          <GitBranch size={12} /> {task.branch}
        </span>
      </div>
      <p className="cloud-step ml-auto max-w-[85%] rounded-2xl rounded-br-sm bg-white/10 px-3.5 py-2.5 text-pretty">
        Show new incidents as they happen, without refreshing the page.
      </p>
      <div className="relative">
        <span
          aria-hidden="true"
          className="cloud-typing absolute text-zinc-400"
        >
          •••
        </span>
        <p className="cloud-response text-pretty text-zinc-300">
          The timeline now updates live. Can I run the tests to check that it
          reconnects after a network drop?
        </p>
      </div>
      <div className="cloud-step cloud-command rounded-xl border border-white/10 bg-white/[0.035] px-3 py-2.5">
        <div className="flex items-center gap-2 font-mono text-xs">
          <Terminal size={15} className="text-zinc-400" /> {task.command}
        </div>
        <div
          className="mt-2 flex min-h-7 items-center justify-between gap-1 text-xs"
          role="status"
        >
          {status === "pending" && (
            <>
              <span className="flex items-center gap-1.5 text-amber-200">
                <ShieldQuestion size={15} /> Needs approval
              </span>
              <button
                type="button"
                className="cursor-pointer rounded-full bg-white px-3 py-1.5 font-medium text-black hover:bg-zinc-200"
                onClick={() => setStatus("running")}
              >
                Approve
              </button>
            </>
          )}
          {status === "running" && (
            <span className="flex items-center gap-2 text-blue-300">
              <LoaderCircle size={15} className="motion-safe:animate-spin" />
              Running tests…
            </span>
          )}
          {status === "passed" && (
            <>
              <span className="flex items-center gap-1.5 text-emerald-300">
                <CheckCircle2 size={15} /> {task.result}
              </span>
              <span className="text-zinc-300">Ready for review</span>
            </>
          )}
        </div>
      </div>
    </>
  );
}

function Sandboxes() {
  return (
    <>
      <p className="font-medium">Active sandboxes</p>
      <div className="cloud-sandboxes">
        <div className="flex items-center justify-center gap-2 font-mono text-xs text-zinc-300">
          <GitBranch size={14} /> atlas / main
        </div>
        <svg
          aria-hidden="true"
          viewBox="0 0 400 48"
          preserveAspectRatio="none"
          className="cloud-fork h-12 w-full"
          fill="none"
          strokeWidth="1.5"
        >
          <path
            d="M200 6V12Q200 25 187 25H110Q96 25 96 40V48"
            stroke="#8ebaff"
            pathLength="1"
          />
          <path
            d="M200 6V12Q200 25 213 25H290Q304 25 304 40V48"
            stroke="#bca5ff"
            pathLength="1"
          />
          <circle cx="200" cy="6" r="3" fill="#eee" />
        </svg>
        <div className="grid grid-cols-2 gap-2 sm:gap-3">
          {tasks.map(({ name, branch, command, result }) => (
            <div
              key={branch}
              className="cloud-sandbox flex flex-col rounded-xl border p-2 first:border-blue-300/25 first:bg-blue-400/5 first:text-blue-300 last:border-violet-300/25 last:bg-violet-400/5 last:text-violet-300 sm:p-3"
            >
              <Box size={18} strokeWidth={1.5} />
              <p className="mt-2 font-medium text-white">{name}</p>
              <p className="mt-1 mb-3 font-mono text-[10px] [overflow-wrap:anywhere] sm:text-xs">
                {branch}
              </p>
              <div className="mt-auto grid border-t border-current/15 pt-2 text-[11px] sm:text-xs">
                <code
                  className="cloud-running col-start-1 row-start-1 flex items-center gap-1"
                  aria-hidden="true"
                >
                  <LoaderCircle
                    size={13}
                    className="motion-safe:animate-spin motion-safe:[animation-iteration-count:3]"
                  />{" "}
                  {command}
                </code>
                <span className="cloud-done col-start-1 row-start-1 flex items-center gap-1 text-emerald-300">
                  <CheckCircle2 size={13} /> {result}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

function Environment() {
  const [state, setState] = useState<"idle" | "verifying" | "verified">("idle");
  useEffect(() => {
    if (state !== "verifying") return;
    const timer = window.setTimeout(() => setState("verified"), 1700);
    return () => window.clearTimeout(timer);
  }, [state]);
  return (
    <>
      <div className="flex items-center justify-between gap-1">
        <p className="font-medium">Cloud environment</p>
        <button
          className="cursor-pointer rounded-full bg-white px-2.5 py-1.5 text-xs font-medium text-black disabled:cursor-default disabled:bg-white/10 disabled:text-emerald-200"
          disabled={state !== "idle"}
          onClick={() => setState("verifying")}
          aria-live="polite"
        >
          {state === "idle"
            ? "Build & verify"
            : state === "verifying"
              ? "Verifying…"
              : "✓ Verified"}
        </button>
      </div>
      <div className="cloud-step">
        <p className="mb-1.5 text-xs text-zinc-400">Repositories</p>
        <div className="cloud-field">
          <Github size={15} /> acme/atlas
          <span className="ml-auto flex items-center gap-1.5 text-zinc-300">
            <Github size={15} /> acme/ui
          </span>
        </div>
      </div>
      <div className="cloud-step">
        <p className="mb-1.5 text-xs text-zinc-400">Install script</p>
        <div className="cloud-field">
          <Terminal size={14} className="shrink-0 text-zinc-400" />
          <code className="cloud-script text-xs text-blue-200">
            pnpm install --frozen-lockfile
          </code>
        </div>
      </div>
      <div className="cloud-step">
        <p className="mb-1.5 text-xs text-zinc-400">Environment variables</p>
        <div className="cloud-field font-mono text-xs">
          DATABASE_URL
          <span className="ml-auto w-1/2 border-l border-white/10 pl-3 text-zinc-300">
            ••••••••
          </span>
        </div>
      </div>
    </>
  );
}

function PatchReview() {
  const [saved, setSaved] = useState(false);
  return (
    <>
      <p className="flex items-center gap-2 font-mono text-xs text-blue-200">
        <GitBranch size={14} />
        feat/live-incidents
      </p>
      <div className="cloud-step overflow-hidden rounded-lg border border-white/15 font-mono text-xs">
        <p className="bg-white/5 px-3 py-2">src/hooks/timeline.ts</p>
        <pre className="bg-red-400/10 px-3 py-2 whitespace-pre-wrap text-red-200">
          - setInterval(refresh, 5000)
        </pre>
        <pre className="bg-emerald-400/10 px-3 py-2 whitespace-pre-wrap text-emerald-200">{`+ const feed = new EventSource(url)
+ feed.onmessage = ({ data }) => {
+   const event = JSON.parse(data)
+   timeline.set(event.id, event)
+ }`}</pre>
      </div>
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="text-zinc-400">Only visible to you</span>
        <button
          onClick={() => setSaved(true)}
          disabled={saved}
          aria-live="polite"
          className="cursor-pointer rounded-full bg-white px-3 py-2 font-medium text-black disabled:cursor-default disabled:bg-white/10 disabled:text-emerald-200"
        >
          {saved ? "✓ Draft saved" : "Save private draft"}
        </button>
      </div>
    </>
  );
}

const scenes = [CloudChat, Sandboxes, Environment, PatchReview];

export function CloudWindow({ active = 0 }: { active?: number }) {
  const [replays, setReplays] = useState<number[]>([]);
  const frame = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    // Start the first conversation only when the browser window comes into view.
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.intersectionRatio < 0.25) return;
        element.dataset.playing = "true";
        observer.disconnect();
      },
      { threshold: 0.25 },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      data-view={active}
      className="cloud-landscape relative isolate flex min-h-[412px] items-end justify-center overflow-clip rounded-2xl px-[6%] pt-28 sm:min-h-[480px]"
    >
      <CloudLandscape />
      <div
        ref={frame}
        role="group"
        aria-label="Cloud workflow demo"
        className="cloud-window relative w-full max-w-[510px] overflow-hidden rounded-t-xl border border-b-0 border-white/20 bg-[#0c0c0e] text-sm text-zinc-100 shadow-2xl"
      >
        <div className="flex items-center justify-between gap-1.5 border-b border-white/10 bg-zinc-900 px-3 py-2 sm:px-4">
          <div className="flex gap-1.5">
            <span className="size-2.5 rounded-full bg-[#ff5f57]" />
            <span className="size-2.5 rounded-full bg-[#febc2e]" />
            <span className="size-2.5 rounded-full bg-[#28c840]" />
          </div>
          <div className="flex w-2/3 items-center justify-center gap-1.5 rounded-md bg-black/40 py-1 text-[10px] text-zinc-400 sm:text-[11px]">
            <LockKeyhole size={11} />
            legioncode.dev/agents
          </div>
          <button
            type="button"
            onClick={() =>
              setReplays((counts) =>
                scenes.map((_, i) => (counts[i] ?? 0) + Number(i === active)),
              )
            }
            aria-label="Replay Cloud demo"
            title="Replay Cloud demo"
            className="cursor-pointer rounded-md p-1.5 text-zinc-400 hover:bg-white/10 hover:text-white"
          >
            <RotateCcw size={14} />
          </button>
        </div>
        {/* Keep the chrome fixed to the tallest scene and preserve completed actions. */}
        <div className="grid">
          {scenes.map((Scene, i) => (
            <div
              key={i + "-" + (replays[i] ?? 0)}
              inert={active !== i}
              className="cloud-view col-start-1 row-start-1 flex min-h-[304px] min-w-0 flex-col gap-4 px-4 py-5 sm:px-6"
            >
              <Scene />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
