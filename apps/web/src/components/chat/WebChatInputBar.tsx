import type { ProviderId } from "@repo/shared-types";
import { ChatInputBar, type ChatInputBarProps } from "@legioncode/client-ui";
import { useComposerPreferences } from "../../lib/composer-preferences";
import { useWebComposerProviderControls } from "./useWebComposerProviderControls.js";

type WebChatInputBarProps = Omit<
  ChatInputBarProps,
  | "renderModelPicker"
  | "providerNotice"
  | "providerQuota"
  | "providerDialog"
  | "showContextWindowUsage"
> & {
  requireProvider?: boolean;
  runId?: string;
  hasMessages?: boolean;
  onModelSelect?: (providerId: ProviderId, modelId: string) => void;
};

export function WebChatInputBar({
  requireProvider,
  runId,
  hasMessages,
  onModelSelect,
  ...props
}: WebChatInputBarProps) {
  const preferences = useComposerPreferences();
  const { hasProviderConnection, ...providerControls } = useWebComposerProviderControls({
    runId,
    sessionId: props.sessionId,
    hasMessages,
    onModelSelect,
    isComposerActiveRun: Boolean(props.isLoading || props.canStop),
    isComposerAvailable: !props.isHidden,
  });
  const needsProvider = requireProvider && !hasProviderConnection;
  return (
    <ChatInputBar
      {...props}
      {...providerControls}
      submissionUnavailableReason={props.submissionUnavailableReason ?? (needsProvider
        ? "Connect a provider to start." : undefined)}
      showSubmissionUnavailableNotice={props.showSubmissionUnavailableNotice ?? !needsProvider}
      providerDialog={props.isHidden ? null : providerControls.providerDialog}
      composerPreferences={preferences}
      showContextWindowUsage={preferences.showContextWindowUsage}
    />
  );
}
