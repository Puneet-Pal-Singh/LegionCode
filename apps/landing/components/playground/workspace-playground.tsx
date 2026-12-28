"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { PanelLeft } from "lucide-react";
import DemoComposer from "./demo-composer";
import AgentChatPanel from "./agent-chat-panel";
import LeftSidebar from "./left-sidebar";
import ReviewPanel, { type Panel } from "./review-panel";
import { tasks, type DemoRun, type RunStatus } from "./mock-tasks";

export default function WorkspacePlayground() {
  const [history, setHistory] = useState([
    tasks.findIndex((t) => t.preview === "incidents"),
  ]);
  const [position, setPosition] = useState(0);
  const active = history[position];
  const [panel, setPanel] = useState<Panel>("Browser");
  const [file, setFile] = useState("");
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [left, setLeft] = useState(true);
  const [right, setRight] = useState(true);
  const [view, setView] = useState<"Projects" | "Activity">("Activity");
  const [mobile, setMobile] = useState("Chat");
  const workspace = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState(false);
  const [runs, setRuns] = useState<DemoRun[]>(() =>
    tasks.map((t) => ({
      status: t.initialStatus,
      unread: Boolean(t.unread),
      settled: Boolean(t.settled),
      updated: -t.minutesAgo,
      step: t.initialStatus === "Ready for review" ? t.output.length - 1 : 0,
    })),
  );
  const statuses = runs.map((run) => run.status);
  const status = statuses[active];
  const task = tasks[active];
  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => setVisible(entry.intersectionRatio >= 0.3),
      { threshold: 0.3 },
    );
    if (workspace.current) observer.observe(workspace.current);
    return () => observer.disconnect();
  }, []);

  // Advance all running chats together, pausing while the demo is offscreen.
  const running = statuses.includes("Running");
  const advance = useEffectEvent(() => {
    const now = Date.now();
    setRuns((current) =>
      current.map((run, i) => {
        if (run.status !== "Running") return run;
        if (run.step + 1 < tasks[i].output.length)
          return { ...run, step: run.step + 1 };
        return {
          ...run,
          status: "Ready for review",
          unread: i !== active,
          updated: now,
        };
      }),
    );
  });
  useEffect(() => {
    if (!visible || !running) return;
    const timer = window.setInterval(() => advance(), 2200);
    return () => window.clearInterval(timer);
  }, [visible, running]);

  function updateStatus(next: RunStatus) {
    const now = Date.now();
    setRuns((current) =>
      current.map((run, i) =>
        i === active
          ? {
              status: next,
              step: 0,
              unread: false,
              settled: false,
              updated: now,
            }
          : run,
      ),
    );
  }
  function settle(indices: number[], settled: boolean) {
    setRuns((current) =>
      current.map((run, i) =>
        indices.includes(i) ? { ...run, settled } : run,
      ),
    );
  }
  function select(index: number) {
    if (index !== active) {
      setHistory([...history.slice(0, position + 1), index]);
      setPosition(position + 1);
    }
    show(index);
  }
  function navigate(next: number) {
    setPosition(next);
    show(history[next]);
  }
  function show(index: number) {
    if (index >= 0)
      setRuns((current) =>
        current.map((run, i) =>
          i === index ? { ...run, unread: false } : run,
        ),
      );
    setPanel(tasks[index]?.preview ? "Browser" : "Changes");
    setFile("");
    setCollapsed([]);
    setRight(index >= 0);
    setMobile("Chat");
  }
  function open(tab: Panel, path = "") {
    setPanel(tab);
    setFile(path);
    if (tab === "Changes") {
      setCollapsed(path ? collapsed.filter((name) => name !== path) : []);
    }
    setRight(true);
    setMobile("Tools");
  }
  return (
    <section
      ref={workspace}
      id="workspace"
      aria-label="Interactive LegionCode Desktop demo"
      className="mx-auto max-w-[1760px] scroll-mt-20 px-3 sm:px-8 xl:px-12 2xl:px-16"
    >
      <div className="overflow-hidden rounded-2xl border border-white/20 bg-[#0c0c0e] text-[13px] text-zinc-200 [&_button:enabled]:cursor-pointer [&_summary]:list-none [&_summary::-webkit-details-marker]:hidden">
        <div className="flex justify-center gap-1 border-b border-white/10 py-2 lg:hidden">
          {["Projects", "Chat", "Tools"].map((name) => (
            <button
              key={name}
              disabled={name === "Tools" && !task}
              onClick={() => setMobile(name)}
              aria-pressed={mobile === name}
              className="rounded-md px-4 py-1.5 text-zinc-400 aria-pressed:bg-white/10 aria-pressed:text-white disabled:opacity-40"
            >
              {name === "Projects" ? view : name}
              {name === "Projects" && statuses.includes("Needs approval") && (
                <span className="ml-1 inline-block size-1.5 rounded-full bg-amber-300">
                  <span className="sr-only">Approval pending</span>
                </span>
              )}
            </button>
          ))}
        </div>
        <div className="flex h-[620px] sm:h-[680px] lg:h-[clamp(724px,54vw,860px)]">
          <div
            className={`${mobile === "Projects" ? "block" : "hidden"} ${left ? "lg:block" : "lg:hidden"} w-full border-r border-white/10 lg:w-[clamp(248px,22vw,340px)]`}
          >
            <LeftSidebar
              active={active}
              runs={runs}
              settle={settle}
              view={view}
              setView={setView}
              hide={() => setLeft(false)}
              select={select}
              back={position > 0 ? () => navigate(position - 1) : undefined}
              forward={
                position < history.length - 1
                  ? () => navigate(position + 1)
                  : undefined
              }
            />
          </div>
          <div
            className={`${mobile === "Chat" ? "block" : "hidden"} min-w-0 flex-1 lg:block`}
          >
            {task ? (
              <AgentChatPanel
                key={active}
                task={task}
                status={status}
                step={runs[active].step}
                updateStatus={updateStatus}
                open={open}
                select={select}
                toggleLeft={left ? undefined : () => setLeft(true)}
                toggleRight={() => setRight(!right)}
              />
            ) : (
              <div className="relative flex h-full flex-col overflow-y-auto bg-black px-4 sm:px-8">
                {!left && (
                  <button
                    className="absolute top-4 left-4 hidden text-zinc-400 hover:text-white lg:block"
                    onClick={() => setLeft(true)}
                    aria-label="Show sidebar"
                  >
                    <PanelLeft size={16} />
                  </button>
                )}
                <div className="my-auto pt-12 pb-24">
                  <DemoComposer select={select} />
                </div>
              </div>
            )}
          </div>
          {task && (
            <div
              className={`${mobile === "Tools" ? "block" : "hidden"} ${right ? "lg:block" : "lg:hidden"} w-full min-w-0 lg:w-[37%]`}
            >
              <ReviewPanel
                key={active}
                task={task}
                status={status}
                step={runs[active].step}
                panel={panel}
                selected={file}
                collapsed={collapsed}
                setCollapsed={setCollapsed}
                open={open}
              />
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
