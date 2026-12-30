import { isSetupPrompt } from "@legioncode/sdk/cloud-skills";
import {
  useState,
  useRef,
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  type ChangeEvent,
  type Ref,
} from "react";
import type { HostedWorkspaceConfiguration } from "@legioncode/sdk";
import { DEFAULT_RUN_MODE, type ProductMode, type RunMode } from "@repo/shared-types";
import { motion } from "framer-motion";
import { useGitHub } from "../github/GitHubContextProvider";
import { useRunContext } from "../../hooks/useRunContext.js";
import { useWorkspaceState } from "../layout/workspace/useWorkspaceState";
import { SidebarContent, type WebPanelHost } from "../layout/workspace/SidebarContent";
import { useGitHubTree } from "../layout/workspace/useGitHubTree";
import { useFileLoader } from "../layout/workspace/useFileLoader";
import type { FileExplorerHandle } from "../FileExplorer";
import {
  type EnvironmentProject,
  useCloudDraftCheckout, CloudEnvironments, ConversationHero, ResumeCloudSetup,
  useChatImageAttachmentDraft,
  type ChatSubmitAttachments,
  type ChatInputBarProps,
  ProjectChooser,
  type ComposerWorkspaceBarProps,
} from "@legioncode/client-ui";
import type { UseChatResult } from "../../hooks/useChat";
import { WebChatInputBar } from "../chat/WebChatInputBar";
import { ChatBranchSelector } from "../chat/ChatBranchSelector";
import { WebComposerWorkspaceBar } from "../chat/WebComposerWorkspaceBar";
import { GitReviewDialog } from "../git/GitReviewDialog";
import { GitReviewProvider } from "../git/GitReviewContext";
import type { AgentSetupDraft, AgentSetupDraftReader } from "./setupDraft";

interface AgentSetupProps {
  environmentProject?: EnvironmentProject;
  sessionTitle?: string;
  initialDraft?: AgentSetupDraft;
  conversation?: Pick<UseChatResult, "input" | "handleInputChange" | "handleSubmit">;
  draftRef?: Ref<AgentSetupDraftReader>;
  sessionId: string;
  productMode: ProductMode;
  onProductModeChange: (mode: ProductMode) => void;
  panel: WebPanelHost;
  mode?: RunMode;
  onModeChange?: (mode: RunMode) => void;
  requiresRepository?: boolean;
  onStart: (config: {
    repo: string;
    branch: string;
    task: string;
    mode: RunMode;
    productMode: ProductMode;
    attachments?: ChatSubmitAttachments;
  }) => void | Promise<void>;
  onRepoClick?: (draft?: AgentSetupDraft) => void;
  projects?: readonly string[];
  onProjectSelect?: (project: string, draft: AgentSetupDraft) => void;
  onNoProject?: (draft: AgentSetupDraft) => void;
  onBranchSelect?: (branch: string) => void | Promise<void>;
}

export function AgentSetup({
  sessionId,
  productMode,
  onProductModeChange,
  environmentProject,
  sessionTitle,
  initialDraft,
  conversation,
  draftRef,
  panel,
  mode: sessionMode,
  onModeChange,
  requiresRepository = false,
  onStart,
  onRepoClick,
  projects = [],
  onProjectSelect,
  onBranchSelect,
  onNoProject,
}: AgentSetupProps) {
  const { repo, branch } = useGitHub();
  const { runId } = useRunContext();
  const [setupMode, setSetupMode] = useState<RunMode>(DEFAULT_RUN_MODE);
  const mode = sessionMode ?? setupMode;
  const starting = useRef(false);
  const [localTask, setLocalTask] = useState(initialDraft?.task ?? "");
  const task = conversation?.input || localTask;
  const currentTask = useRef(task);
  useLayoutEffect(() => { currentTask.current = task; }, [task]);
  const changeInput = conversation?.handleInputChange;
  const setTask = useCallback((value: string) => {
    if (changeInput) changeInput({ target: { value } } as ChangeEvent<HTMLTextAreaElement>);
    else setLocalTask(value);
  }, [changeInput]);
  // Transfer an incoming draft once. Keep its text visible to one-use setup
  // launches on the first render, and prefer any input restored by chat.
  useLayoutEffect(() => {
    if (!changeInput || !localTask) return;
    if (!conversation?.input) setTask(localTask);
    setLocalTask("");
  }, [changeInput, conversation?.input, localTask, setTask]);
  const [launch, setLaunch] = useState(initialDraft?.setupLaunch);
  const recover = !task && sessionTitle?.startsWith("Set up ");
  const cloudSetup = recover || isSetupPrompt(task);
  const imageDraft = useChatImageAttachmentDraft(
    true,
    initialDraft?.imageAttachments,
  );
  const currentDraft = useCallback(
    (): AgentSetupDraft => ({
      task,
      imageAttachments: imageDraft.attachments,
      productMode,
    }),
    [task, imageDraft.attachments, productMode],
  );
  useImperativeHandle(draftRef, () => ({ getDraft: currentDraft }), [
    currentDraft,
  ]);
  const [isGitReviewOpen, setIsGitReviewOpen] = useState(false);
  const explorerRef = useRef<FileExplorerHandle>(null);
  const activeRunId = runId ?? "";
  const sidebar = useWorkspaceState();
  const {
    repoTree,
    isLoadingTree,
    repoTreeError,
    retryRepoTree,
    repo: githubRepo,
    branch: githubBranch,
    isGitHubLoaded,
  } = useGitHubTree();
  const { handleFileClick, handleGitHubFileSelect } = useFileLoader({
    sessionId,
    runId: activeRunId,
    setIsLoadingContent: sidebar.setIsLoadingContent,
    setContentError: sidebar.setContentError,
    openFileTab: sidebar.openFileTab,
  });

  const hasRepositoryContext = Boolean(repo?.full_name);
  const missingRepository = requiresRepository && !hasRepositoryContext;

  const projectScope = JSON.stringify([sessionId, repo?.full_name, branch, environmentProject?.scopeKey, environmentProject?.workspaceId, requiresRepository]);
  const [destination, setDestination] = useState<HostedWorkspaceConfiguration>();
  const [refresh, setRefresh] = useState(0);
  const checkout = useCloudDraftCheckout({
    client: environmentProject?.client, scope: projectScope, sessionId, destination, input: task, mode, productMode,
    workspaceId: environmentProject?.workspaceId, repository: repo?.full_name, branch,
    reload: () => { setDestination(undefined); setRefresh(n => n + 1); },
  });

  const submit: ChatInputBarProps["onSubmit"] = async (attachments, delivery, builder) => {
    if (starting.current || missingRepository || delivery) return false;
    launch?.cancel();
    starting.current = true;
    try {
      if (requiresRepository && !await checkout.verify()) return false;
      // The SDK review capture must span reservation through acknowledgement.
      // Queuing a first prompt would drop the builder and finish capture early.
      if (builder) {
        if (!conversation || attachments || !task.trim()) return false;
        return await conversation.handleSubmit(undefined, undefined, builder);
      }
      await onStart({
        repo: repo?.full_name || "",
        branch: branch || "main",
        task: task.trim() || "Analyze the attached image(s).",
        mode,
        productMode,
        attachments,
      });
      if (currentTask.current === task) setTask("");
      return true;
    } finally {
      starting.current = false;
    }
  };

  const renderProjectTrigger: ComposerWorkspaceBarProps["renderProjectTrigger"] =
    onRepoClick || onProjectSelect || onNoProject
      ? (trigger) => (
          <ProjectChooser
            key={projectScope}
            currentProject={projects.includes(repo?.full_name ?? "") ? repo?.full_name : repo?.name}
            projects={projects.map(id => ({ id, label: id.split("/").at(-1) || id, detail: id.includes("/") ? id.split("/")[0] : undefined }))}
            onSelect={(project) => onProjectSelect?.(project, currentDraft())}
            onNewProject={() => onRepoClick?.(currentDraft())}
            onNoProject={onNoProject && (() => onNoProject(currentDraft()))}
          >
            {trigger}
          </ProjectChooser>
        )
      : undefined;

  return (
    <GitReviewProvider
      key={`${sessionId}:${activeRunId}`}
      isReviewOpen={isGitReviewOpen}
      isReviewActive={isGitReviewOpen || (panel.visible && sidebar.activeId === "changes")}
      isReviewDataEnabled={isGitReviewOpen}
      onReviewOpenChange={setIsGitReviewOpen}
    >
      {checkout.notice}
      <motion.div
        className="flex-1 flex bg-black relative overflow-hidden"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.3 }}
      >
        <main className="min-h-0 min-w-0 flex-1 overflow-y-auto px-3 py-3 sm:px-6 sm:py-4">
          <ConversationHero cloudSetup={cloudSetup}
            projectName={repo?.name}
            onNoProject={onNoProject && (() => onNoProject(currentDraft()))}
            showProjectChip={false}
            renderProjectTrigger={renderProjectTrigger}
          >
            {recover && sessionTitle && environmentProject && <ResumeCloudSetup project={environmentProject} title={sessionTitle} sessionId={sessionId}
              restore={(prompt, request) => { setLaunch(request); setTask(prompt); }} />}
            {cloudSetup && !recover && environmentProject && <CloudEnvironments project={environmentProject} composer={{ input: task, onChange: setTask }} />}
            <WebChatInputBar
              layout="hero"
              setupLaunch={destination && environmentProject && repo?.full_name === launch?.repository &&
                productMode === "ask_always" && !imageDraft.attachments.length ? launch : undefined}
              requireProvider
              sessionId={sessionId}
              input={task}
              onChange={input => { launch?.cancel(); setTask(input); }}
              onSubmit={submit}
              submissionUnavailableReason={checkout.checking ? "Checking Cloud checkout…" : missingRepository ? "Connect a repository to start." : undefined}
              imageDraft={imageDraft}
              mode={mode}
              onModeChange={onModeChange ?? setSetupMode}
              permissionMode={productMode}
              onPermissionModeChange={onProductModeChange}
              repoTree={repoTree}
              isLoadingRepoTree={isLoadingTree}
              repoTreeError={repoTreeError}
              retryRepoTree={retryRepoTree}
              workspaceBar={
                <WebComposerWorkspaceBar
                  key={refresh}
                  scopeKey={projectScope}
                  projectless={!requiresRepository}
                  onDestination={setDestination}
                  projectName={repo?.name}
                  renderProjectTrigger={renderProjectTrigger}
                  environments={requiresRepository && environmentProject ? { project: environmentProject, composer: { input: task, onChange: setTask } } : undefined}
                  branchControl={hasRepositoryContext ? <ChatBranchSelector onBranchSelect={onBranchSelect} /> : null}
                />
              }
            />
          </ConversationHero>
        </main>

        <SidebarContent
          host={panel}
          state={sidebar}
          files={{
            repo: githubRepo, isGitHubLoaded, repoTree, isLoadingTree: Boolean(isLoadingTree),
            repoTreeError, retryRepoTree, branch: githubBranch || "main", explorerRef,
            sandboxId: sessionId, runId: activeRunId,
            onGitHubFileSelect: handleGitHubFileSelect, onLocalFileSelect: handleFileClick,
          }}
        />

        <GitReviewDialog
          key={`${activeRunId}:${isGitReviewOpen ? "open" : "closed"}:review`}
        />
      </motion.div>
    </GitReviewProvider>
  );
}
