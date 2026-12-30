import { createContext } from "react";
import type { EnvironmentProject, SetupLaunch } from "@legioncode/client-ui";
import type { ProductMode } from "@repo/shared-types";
import type { ChatImageAttachment } from "@legioncode/client-ui";

export const SetupLauncher = createContext<Pick<EnvironmentProject, "scopeKey" | "openSetup"> | undefined>(undefined);

/** An unsent UI draft transferred only after an explicit project choice. */
export interface AgentSetupDraft {
  task: string;
  setupLaunch?: SetupLaunch;
  imageAttachments: ChatImageAttachment[];
  productMode?: ProductMode;
}

/** Reads the mounted composer's draft without introducing another draft owner. */
export interface AgentSetupDraftReader {
  getDraft(): AgentSetupDraft;
}

export function copySetupDraft(draft: AgentSetupDraft): AgentSetupDraft {
  return {
    task: draft.task,
    ...(draft.productMode ? { productMode: draft.productMode } : {}),
    // The source composer owns its object URLs. Data URLs remain valid after it unmounts.
    imageAttachments: draft.imageAttachments.map((image) => ({
      ...image,
      previewUrl: image.dataUrl,
    })),
  };
}
