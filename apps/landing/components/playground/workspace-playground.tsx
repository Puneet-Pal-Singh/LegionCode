"use client";

import { useState } from "react";
import { PanelLeft } from "lucide-react";
import DemoComposer from "./demo-composer";
import AgentChatPanel from "./agent-chat-panel";
import LeftSidebar from "./left-sidebar";
import ReviewPanel, { type Panel } from "./review-panel";
import { tasks } from "./mock-tasks";

export default function WorkspacePlayground() {
  const [history, setHistory] = useState([0]);
  const [position, setPosition] = useState(0);
  const active = history[position];
  const [panel, setPanel] = useState<Panel>("Browser");
  const [file, setFile] = useState("");
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [left, setLeft] = useState(true);
  const [right, setRight] = useState(true);
  const [mobile, setMobile] = useState("Chat");
  const task = tasks[active];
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
      id="workspace"
      aria-label="Interactive LegionCode Desktop demo"
      className="mx-auto max-w-[1760px] scroll-mt-20 px-2 sm:px-5 2xl:px-7"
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
              {name}
            </button>
          ))}
        </div>
        <div className="flex h-[620px] sm:h-[680px] lg:h-[clamp(724px,54vw,860px)]">
          <div
            className={`${mobile === "Projects" ? "block" : "hidden"} ${left ? "lg:block" : "lg:hidden"} w-full border-r border-white/10 lg:w-[clamp(244px,20vw,310px)]`}
          >
            <LeftSidebar
              active={active}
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
                open={open}
                select={select}
                toggleLeft={() => setLeft(!left)}
                toggleRight={() => setRight(!right)}
              />
            ) : (
              <div className="relative flex h-full flex-col overflow-y-auto bg-black px-4 sm:px-8">
                <button
                  className="absolute top-4 left-4 hidden text-zinc-400 hover:text-white lg:block"
                  onClick={() => setLeft(!left)}
                  aria-label="Toggle projects"
                >
                  <PanelLeft size={16} />
                </button>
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
