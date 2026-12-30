"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { PanelLeft } from "lucide-react";
import DemoComposer from "./demo-composer";
import AgentChatPanel from "./agent-chat-panel";
import LeftSidebar from "./left-sidebar";
import ReviewPanel, { type Panel } from "./review-panel";
import { tasks, type DemoRun, type RunStatus } from "./mock-tasks";

export default function WorkspacePlayground({ compact }: { compact: boolean }) {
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
  // In two-pane layouts the sidebar and the tools share the space beside chat.
  const showSidebar = left && !(compact && right);
  function revealSidebar() {
    setLeft(true);
    if (compact) setRight(false);
  }
  const [view, setView] = useState<"Projects" | "Activity">("Activity");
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
      ([entry]) => setVisible(entry.isIntersecting),
      { rootMargin: "-64px 0px -64px 0px" },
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
  }
  function open(tab: Panel, path = "") {
    setPanel(tab);
    setFile(path);
    if (tab === "Changes") {
      setCollapsed(path ? collapsed.filter((name) => name !== path) : []);
    }
    setRight(true);
  }
  return (
    <section
      ref={workspace}
      aria-label="Interactive LegionCode Desktop demo"
      className="flex h-full overflow-hidden rounded-2xl border border-white/20 bg-[#0c0c0e] text-[13px] text-zinc-200 [&_button:enabled]:cursor-pointer [&_summary]:list-none [&_summary::-webkit-details-marker]:hidden"
    >
      <div
        hidden={!showSidebar}
        className="w-[clamp(248px,22vw,340px)] border-r border-white/10"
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
      <div className="min-w-0 flex-1">
        {task ? (
          <AgentChatPanel
            key={active}
            task={task}
            status={status}
            step={runs[active].step}
            updateStatus={updateStatus}
            open={open}
            select={select}
            toggleLeft={showSidebar ? undefined : revealSidebar}
            toggleRight={() => setRight(!right)}
          />
        ) : (
          <div className="relative flex h-full flex-col overflow-y-auto bg-black px-4 sm:px-8">
            {!showSidebar && (
              <button
                className="absolute top-4 left-4 text-zinc-400 hover:text-white"
                onClick={revealSidebar}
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
        <div hidden={!right} className="w-[37%] min-w-[310px]">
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
    </section>
  );
}
