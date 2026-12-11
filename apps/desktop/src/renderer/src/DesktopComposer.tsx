import { ChatInputBar } from "@legioncode/client-ui";
import type { AppServerClient } from "@legioncode/sdk";
import {
  PRODUCT_MODES,
  parseLocalSubagents,
  isSubagentSource,
  type ThreadId,
  type WorkspaceId,
} from "@repo/platform-protocol";
import { useEffect, useMemo, useRef, useState } from "react";

interface Props {
  client: Pick<AppServerClient, "getProviderSelection" | "listWorkspaceFileMentions">;
  subagentProvider?: string;
  workspaceId: WorkspaceId;
  threadId: ThreadId;
  busy: boolean;
  isHidden?: boolean;
  submissionUnavailableReason?: string;
  onSubmit: (prompt: string) => Promise<boolean>;
  onStop?: () => Promise<void>;
  onOpenSettings: () => void;
  providerRevision: number;
}

type Selection = Awaited<ReturnType<AppServerClient["getProviderSelection"]>>;

/** Draft and delivery state only. The provider route is read from the App Server. */
export function DesktopComposer(props: Props) {
  return (
    <ThreadComposer key={`${props.workspaceId}:${props.threadId}`} {...props} />
  );
}

function ThreadComposer({
  client,
  workspaceId,
  subagentProvider,
  threadId,
  busy,
  isHidden = false,
  submissionUnavailableReason,
  onSubmit,
  onStop,
  onOpenSettings,
  providerRevision,
}: Props) {
  const [input, setInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [route, setRoute] = useState<{
    client: Props["client"];
    selection: Selection;
    error?: string;
  } | null>(null);
  const submittingRequest = useRef(false);
  const stoppingRequest = useRef(false);

  useEffect(() => {
    let active = true;
    setRoute(null);
    void client
      .getProviderSelection()
      .then((selection) => {
        if (active) setRoute({ client, selection });
      })
      .catch(() => {
        if (active)
          setRoute({
            client,
            selection: null,
            error:
              "Provider selection could not be loaded. Open Settings to retry.",
          });
      });
    return () => {
      active = false;
    };
  }, [client, providerRevision]);

  const selection = route?.client === client ? route.selection : null;
  const { roles, task, files } = parseLocalSubagents(input);
  const supported = !!selection && selection.providerId === subagentProvider;
  const [catalog, setCatalog] = useState<string[]>();
  const repoTree = useMemo(() => catalog?.map((path) => ({ path, type: "file", sha: "" })), [catalog]);
  const [fileError, setFileError] = useState<string>();
  const [revision, retry] = useState(0);
  const needsFiles = !!subagentProvider && /(?:^|\s)@/u.test(task);
  useEffect(() => {
    if (!needsFiles) return;
    let active = true;
    const timer = setTimeout(() => {
      void client.listWorkspaceFileMentions({ workspaceId, path: "." }).then(({ files }) => {
        if (active) {
          setCatalog(files.filter(isSubagentSource));
          setFileError(undefined);
        }
      }).catch(() => {
        if (active) setFileError("Couldn’t load source files.");
      });
    }, 200);
    return () => { active = false; clearTimeout(timer); };
  }, [client, workspaceId, needsFiles, revision]);

  const delegationIssue = roles.length === 0 ? undefined :
    !supported ? "Select an OpenAI model in Settings to use subagents." :
    !task.trim() ? "Describe the task for your subagents." :
    task.length > 100_000 ? "Shorten the task to 100,000 characters." :
    files.length > 8 ? "Mention up to eight files for subagents." :
    files.some((file) => !isSubagentSource(file)) ? "Mention only project source files." : undefined;
  const unavailable =
    submissionUnavailableReason ??
    (submitting ? "Confirming message delivery…" : undefined) ??
    (route?.client !== client
      ? "Loading the selected provider and model…"
      : route.error) ??
    (!selection
      ? "Select a provider and model in Settings before sending."
      : undefined) ?? delegationIssue;

  return (
    <div>
      {error ? (
        <p role="alert" className="mb-2 text-sm text-red-300">
          {error}
        </p>
      ) : null}
      <ChatInputBar
        isHidden={isHidden}
        sessionId={threadId}
        input={input}
        onChange={(value) => {
          setInput(value);
          setError(null);
        }}
        mode="plan"
        placeholder={subagentProvider ? "Ask about your project, or @ to choose a subagent" : undefined}
        subagents={subagentProvider ? { available: supported, openSettings: onOpenSettings } : undefined}
        repoTree={repoTree}
        isLoadingRepoTree={needsFiles && !catalog && !fileError}
        repoTreeError={fileError}
        retryRepoTree={() => { setFileError(undefined); retry((value) => value + 1); }}
        permissionMode={PRODUCT_MODES.ASK_ALWAYS}
        showContextWindowUsage={false}
        submissionUnavailableReason={unavailable}
        attachmentsAvailable={false}
        renderModelPicker={() => (
          <button
            type="button"
            onClick={onOpenSettings}
            aria-label="Select provider and model"
            className="min-w-0 max-w-[min(100%,16rem)] truncate rounded px-2 py-1 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            title={
              selection
                ? `${selection.providerId} / ${selection.modelId}`
                : "Select provider and model in Settings"
            }
          >
            {selection
              ? `${selection.providerId} / ${selection.modelId}`
              : "Select model"}
          </button>
        )}
        providerNotice={
          unavailable ? undefined : (
            <p className="mt-2 text-xs text-zinc-400">
              {roles.length
                ? `Read only · ${roles.length} ${roles.length === 1 ? "subagent" : "subagents"} · ${files.length ? `${files.length} source ${files.length === 1 ? "file" : "files"}` : "Task text only. Mention @files to share code."}`
                : "Plan · Read only"}
            </p>
          )
        }
        isLoading={busy}
        canStop={busy && Boolean(onStop) && !stopping}
        onSubmit={async (attachments) => {
          if (
            isHidden ||
            attachments?.imageAttachments.length ||
            unavailable ||
            busy ||
            submittingRequest.current ||
            !input.trim()
          )
            return false;
          const prompt = input;
          submittingRequest.current = true;
          setSubmitting(true);
          setError(null);
          try {
            const accepted = await onSubmit(prompt);
            if (accepted)
              setInput((current) => (current === prompt ? "" : current));
            return accepted;
          } catch (error) {
            setError(
              error instanceof Error
                ? error.message
                : "The message could not be confirmed. Your draft has been kept.",
            );
            return false;
          } finally {
            submittingRequest.current = false;
            setSubmitting(false);
          }
        }}
        onStop={
          onStop
            ? () => {
                if (stoppingRequest.current) return;
                stoppingRequest.current = true;
                setStopping(true);
                setError(null);
                void onStop()
                  .catch(() =>
                    setError(
                      "Stop could not be confirmed. Waiting for runtime status.",
                    ),
                  )
                  .finally(() => {
                    stoppingRequest.current = false;
                    setStopping(false);
                  });
              }
            : undefined
        }
      />
    </div>
  );
}
