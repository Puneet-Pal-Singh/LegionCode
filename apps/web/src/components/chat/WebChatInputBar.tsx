import { useState } from "react";
import { McpDialog } from "../mcp/McpDialog";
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
  const [mcpSession, openMcp] = useState<string | null>(null);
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
  const inputBar = (
    <ChatInputBar
      {...props}
      {...providerControls}
      onOpenMcp={() => openMcp(props.sessionId)}
      submissionUnavailableReason={props.submissionUnavailableReason ?? (needsProvider
        ? "Connect a provider to start." : undefined)}
      showSubmissionUnavailableNotice={props.showSubmissionUnavailableNotice ?? !needsProvider}
      providerDialog={props.isHidden ? null : providerControls.providerDialog}
      composerPreferences={preferences}
      showContextWindowUsage={preferences.showContextWindowUsage}
    />
  );
  return (
    <>
      {inputBar}
      {!props.isHidden && mcpSession === props.sessionId && (
        <McpDialog key={props.sessionId} close={() => openMcp(null)} attach={context => {
          props.onChange(props.input ? props.input + "\n\n" + context : context);
          openMcp(null);
        }} />
      )}
    </>
  );
}
