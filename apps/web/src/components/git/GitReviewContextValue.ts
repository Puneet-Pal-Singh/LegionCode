import { createContext } from "react";
import type { useGitCommit } from "../../hooks/useGitCommit";
import type {
  DiffContent,
  EditArtifactIdentity,
  FileStatus,
  GitMutationErrorCode,
  GitMutationErrorMetadata,
  GitStatusResponse,
} from "@repo/shared-types";
import type { ReviewScope } from "@legioncode/client-ui";
import type {
  ReviewSourceSelection,
  CanonicalTurnReviewSource,
} from "../../services/review/ReviewSourceResolver";
import type {
  CreateReviewCommentInput,
  ReviewCommentDraft,
} from "@legioncode/client-ui";

export interface GitReviewProviderProps {
  children: React.ReactNode;
  isReviewOpen: boolean;
  onReviewOpenChange: (open: boolean) => void;
  isReviewActive?: boolean;
  isReviewDataEnabled?: boolean;
  isGitWorkspaceRecovering?: boolean;
  canonicalTurnReview?: CanonicalTurnReviewSource | null;
  artifactIdentity?: EditArtifactIdentity | null;
  /** Null means the hosted workspace has no authorized saved-review scope. */
  hostedSavedReviewKey?: string | null;
  isSavedReviewSidebarVisible?: boolean;
}

export interface GitReviewContextValue {
  status: GitStatusResponse | null;
  gitAvailable: boolean;
  statusLoading: boolean;
  isGitWorkspaceRecovering: boolean;
  statusError: string | null;
  readTurnFile?: (path: string) => DiffContent | null;
  diff: DiffContent | null;
  diffError: string | null;
  stageError: string | null;
  commitError: string | null;
  commitErrorCode: GitMutationErrorCode | null;
  commitErrorMetadata: GitMutationErrorMetadata | null;
  diffLoading: boolean;
  pendingReceipt: string | null;
  confirmationState: ReturnType<typeof useGitCommit>["confirmationState"];
  stopConfirmation: () => void;
  isReviewOpen: boolean;
  selectedFile: FileStatus | null;
  reviewFiles: FileStatus[];
  stagedFiles: Set<string>;
  commitMessage: string;
  reviewComments: ReviewCommentDraft[];
  selectedReviewComments: ReviewCommentDraft[];
  selectedReviewCommentCount: number;
  selectedReviewCommentsForFile: ReviewCommentDraft[];
  currentDiffFingerprint: string | null;
  reviewScope: ReviewScope;
  setReviewScope: (scope: ReviewScope) => void;
  reviewSource: ReviewSourceSelection;
  reviewSourceLoading: boolean;
  reviewSourceError: string | null;
  canonicalReviewAvailable: boolean;
  openReview: (path?: string) => void;
  openPromptArtifactReview: (
    artifactId: string,
    assistantMessageId?: string,
    identity?: EditArtifactIdentity,
  ) => void;
  selectPromptArtifactReview: (
    artifactId: string,
    assistantMessageId?: string,
    identity?: EditArtifactIdentity,
  ) => void;
  openLiveGitReview: () => void;
  selectCanonicalTurnReview: (source: CanonicalTurnReviewSource) => void;
  closeReview: () => void;
  selectFile: (file: FileStatus) => void;
  addReviewComment: (input: CreateReviewCommentInput) => void;
  deleteReviewComment: (commentId: string) => void;
  toggleReviewCommentSelected: (
    commentId: string,
    nextSelected: boolean,
  ) => void;
  markReviewCommentsDispatching: (commentIds: string[]) => void;
  markReviewCommentsDispatched: (commentIds: string[]) => void;
  markReviewCommentsDispatchFailed: (
    commentIds: string[],
    options?: { reselect: boolean },
  ) => void;
  toggleFileStaged: (path: string, nextStaged: boolean) => Promise<void>;
  stageAll: () => Promise<boolean>;
  unstageAll: () => Promise<boolean>;
  createBranch: (branch: string) => Promise<string>;
  pushBranch: (branch: string) => Promise<string>;
  submitCommit: ReturnType<typeof useGitCommit>["commit"];
  setCommitMessage: (message: string) => void;
  refetch: () => Promise<void>;
}

export const GitReviewContext = createContext<GitReviewContextValue | null>(
  null,
);
