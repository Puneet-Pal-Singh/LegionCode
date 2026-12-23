import { Check, KeyRound, Terminal } from "lucide-react";
import { ProviderIcon } from "../provider/ProviderIcon.js";

export type AgentSignInMethod = "chatgpt" | "cli" | "key";

export function AgentSignInMethods({
  codex,
  method,
  onChange,
  disabled,
}: {
  codex: boolean;
  method: AgentSignInMethod;
  onChange(method: AgentSignInMethod): void;
  disabled?: boolean;
}) {
  const methods = [
    ...(codex
      ? [
          {
            id: "chatgpt" as const,
            label: "ChatGPT",
            icon: <ProviderIcon providerId="openai" />,
          },
        ]
      : []),
    {
      id: "cli" as const,
      label: "CLI",
      icon: <Terminal size={22} aria-hidden />,
    },
    {
      id: "key" as const,
      label: "API key",
      icon: <KeyRound size={22} aria-hidden />,
    },
  ];
  return (
    <div
      className="lc-agent-options"
      role="group"
      aria-label="Sign-in method"
    >
      {methods.map((item) => (
        <button
          type="button"
          className="lc-agent-option"
          key={item.id}
          disabled={disabled}
          aria-pressed={method === item.id}
          onClick={() => onChange(item.id)}
        >
          {item.icon}
          {item.label}
          {method === item.id && <Check size={16} aria-hidden />}
        </button>
      ))}
    </div>
  );
}
