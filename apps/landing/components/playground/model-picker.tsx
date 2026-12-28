"use client";
import { Check } from "lucide-react";
import Image from "next/image";
import { useState } from "react";
import { AiOutlineOpenAI } from "react-icons/ai";
import { SiDeepseek } from "react-icons/si";
import { agentIconSrc } from "@/lib/agent-icon";
import type { DemoTask } from "./mock-tasks";
import DemoPopover from "./demo-popover";

const models = [
  {
    name: "GPT-6.3 Astra",
    short: "6.3 Astra",
    icon: <AiOutlineOpenAI aria-hidden size={16} className="text-white" />,
  },
  {
    name: "Claude Opus 5.6",
    short: "Opus 5.6",
    icon: (
      <Image
        src={agentIconSrc("Claude Code")}
        alt=""
        width={16}
        height={16}
        unoptimized
      />
    ),
  },
  {
    name: "Gemini Neon",
    short: "Gemini Neon",
    icon: (
      <Image
        src="/brands/gemini.svg"
        alt=""
        width={16}
        height={16}
        unoptimized
      />
    ),
  },
  {
    name: "DeepSeek-V4.1-Flash-1214",
    short: "V4.1 Flash",
    icon: <SiDeepseek aria-hidden size={16} color="#4D6BFE" />,
  },
];
const efforts = ["Low", "Medium", "High", "Extra High"];

export function ModelLabel({ model = models[0], effort = "Extra High" }) {
  const { icon, short } = model;
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap font-medium text-zinc-300">
      <span className="mr-0.5 shrink-0">{icon}</span>
      {short}
      <span className="text-neutral-400">{effort}</span>
    </span>
  );
}

export default function ModelPicker({
  agent = "Codex",
}: {
  agent?: DemoTask["agent"];
}) {
  const defaults = {
    Codex: 0,
    "Claude Code": 1,
    Antigravity: 2,
    LegionCode: 3,
  };
  const [model, setModel] = useState(models[defaults[agent]]);
  const [effort, setEffort] = useState("Extra High");

  return (
    <DemoPopover
      label={`Model and reasoning, ${model.name}, ${effort}`}
      trigger={<ModelLabel model={model} effort={effort} />}
      triggerClass="flex h-8 items-center rounded-md px-1 hover:bg-white/5 aria-expanded:bg-white/5"
      position="right-2 bottom-14 w-[268px] max-w-[calc(100%-1rem)]"
    >
      {(close) => (
        <>
          <div role="group" aria-label="Model">
            {models.map((item) => (
              <button
                key={item.name}
                type="button"
                aria-pressed={model === item}
                className="flex w-full items-center gap-2 px-2 py-2 text-left aria-pressed:bg-white/5"
                onClick={() => {
                  setModel(item);
                  close();
                }}
              >
                <span className="shrink-0">{item.icon}</span>
                {item.name}
                {item === model && (
                  <Check size={14} className="ml-auto shrink-0" />
                )}
              </button>
            ))}
          </div>
          <div
            className="mt-1 border-t border-white/10 px-1 pt-2 pb-1"
            role="group"
            aria-label="Reasoning effort"
          >
            <p className="mb-1.5 px-1 text-xs text-zinc-400">
              Reasoning effort
            </p>
            <div className="flex justify-between gap-0.5 text-xs">
              {efforts.map((value) => (
                <button
                  type="button"
                  key={value}
                  aria-pressed={effort === value}
                  className="px-1.5 py-1.5 text-zinc-400 aria-pressed:bg-white/10 aria-pressed:text-zinc-100"
                  onClick={() => {
                    setEffort(value);
                    close();
                  }}
                >
                  {value}
                </button>
              ))}
            </div>
          </div>
        </>
      )}
    </DemoPopover>
  );
}
