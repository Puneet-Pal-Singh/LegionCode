"use client";

import { useState } from "react";
import AgentChatPanel from "./agent-chat-panel";
import LeftSidebar from "./left-sidebar";
import ReviewPanel, { type Panel } from "./review-panel";
import { tasks } from "./mock-tasks";

export default function WorkspacePlayground() {
  const [active, setActive] = useState(0);
  const [panel, setPanel] = useState<Panel>("Browser");
  const [file, setFile] = useState("");
  const [left, setLeft] = useState(true);
  const [right, setRight] = useState(true);
  const [mobile, setMobile] = useState("Chat");
  const task = tasks[active];
  function select(index: number) {
    setActive(index);
    setPanel(tasks[index]?.preview ? "Browser" : "Changes");
    setFile("");
    setRight(index >= 0);
    setMobile("Chat");
  }
  function open(tab: Panel, path = "") {
    setPanel(tab);
    setFile(path);
    setRight(true);
    setMobile("Tools");
  }
  return (
    <section
      id="workspace"
      aria-label="Interactive LegionCode Desktop preview"
      className="mx-auto max-w-[1328px] px-3 sm:px-6"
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
        <div className="flex h-[540px] sm:h-[580px] lg:h-[610px]">
          <div
            className={`${mobile === "Projects" ? "block" : "hidden"} ${left ? "lg:block" : "lg:hidden"} w-full border-r border-white/10 lg:w-[21%]`}
          >
            <LeftSidebar active={active} select={select} />
          </div>
          <div
            className={`${mobile === "Chat" ? "block" : "hidden"} min-w-0 flex-1 lg:block`}
          >
            {task ? (
              <AgentChatPanel
                key={active}
                task={task}
                open={open}
                toggleLeft={() => setLeft(!left)}
                toggleRight={() => setRight(!right)}
              />
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-3 bg-black p-5">
                <h3 className="mb-3 text-xl">Try a sample task</h3>
                {tasks.map((t, i) => (
                  <button
                    className="rounded-lg border border-white/15 px-4 py-2 hover:bg-white/10"
                    key={t.title}
                    onClick={() => select(i)}
                  >
                    {t.title}
                  </button>
                ))}
              </div>
            )}
          </div>
          {task && (
            <div
              className={`${mobile === "Tools" ? "block" : "hidden"} ${right ? "lg:block" : "lg:hidden"} w-full min-w-0 lg:w-[38%]`}
            >
              <ReviewPanel
                key={active}
                task={task}
                panel={panel}
                selected={file}
                open={open}
              />
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
