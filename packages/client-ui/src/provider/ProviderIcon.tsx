import type { IconType } from "react-icons";
import {
  SiAnthropic,
  SiCloudflare,
  SiClaudecode,
  SiGooglegemini,
  SiGithubcopilot,
  SiGithub,
  SiMistralai,
  SiOpencode,
  SiOpenrouter,
  SiVercel,
} from "react-icons/si";
import { AiOutlineOpenAI } from "react-icons/ai";
import { LegionCodeMark } from "../LegionCodeMark.js";
import { providerPaths } from "./providerPaths.js";
import { Cpu } from "lucide-react";
import type { ReactElement } from "react";

const BRAND_ICONS: Record<string, IconType> = {
  anthropic: SiAnthropic,
  "cloudflare-ai": SiCloudflare,
  "cloudflare-workers-ai": SiCloudflare,
  "cloudflare-ai-gateway": SiCloudflare,
  claude: SiClaudecode,
  google: SiGooglegemini,
  "github-copilot": SiGithubcopilot,
  "github-models": SiGithub,
  gemini: SiGooglegemini,
  mistral: SiMistralai,
  openai: AiOutlineOpenAI,
  opencode: SiOpencode,
  "opencode-go": SiOpencode,
  "opencode-zen": SiOpencode,
  openrouter: SiOpenrouter,
  vercel: SiVercel,
};

export interface ProviderIconProps {
  providerId: string;
  className?: string;
}

export function ProviderIcon({
  providerId,
  className,
}: ProviderIconProps): ReactElement {
  const BrandIcon = Object.hasOwn(BRAND_ICONS, providerId) ? BRAND_ICONS[providerId] : undefined;
  const paths = providerPaths.get(providerId === "togetherai" ? "together" : providerId);

  return (
    <span
      aria-hidden="true"
      className={[
        "inline-flex size-7 shrink-0 items-center justify-center text-zinc-300",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {BrandIcon ? (
        <BrandIcon size={17} />
      ) : providerId === "axis" ? (
        <LegionCodeMark className="size-[17px]" />
      ) : paths ? (
        <svg viewBox="0 0 24 24" width={17} height={17} fill="currentColor" fillRule="evenodd">
          {paths.map(path => <path key={path} d={path} />)}
        </svg>
      ) : (
        <Cpu size={17} />
      )}
    </span>
  );
}
