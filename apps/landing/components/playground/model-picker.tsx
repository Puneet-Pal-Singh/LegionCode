"use client";
import { Check } from "lucide-react";
import { useState } from "react";
import { AiOutlineOpenAI } from "react-icons/ai";
import { SiClaude, SiDeepseek, SiGooglegemini } from "react-icons/si";
import type { DemoTask } from "./mock-tasks";
import DemoPopover from "./demo-popover";

const models = [
  { name: "GPT-6.3 Astra", short: "6.3 Astra", Icon: AiOutlineOpenAI },
  { name: "Claude Opus 5.6", short: "Opus 5.6", Icon: SiClaude },
  { name: "Gemini Neon", short: "Gemini Neon", Icon: SiGooglegemini },
  { name: "DeepSeek-V4.1-Flash-1214", short: "V4.1 Flash", Icon: SiDeepseek },
];
const efforts = ["Low", "Medium", "High", "Extra High"];

export function ModelLabel({ model = models[0], effort = "Extra High" }) {
  const { Icon, short } = model;
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap font-medium text-zinc-300">
      <Icon aria-hidden size={16} className="mr-0.5 text-neutral-400" />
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
                <item.Icon
                  aria-hidden
                  size={16}
                  className="shrink-0 text-zinc-400"
                />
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
