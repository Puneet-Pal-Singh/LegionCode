import { forwardRef } from "react";
import { SharedFileExplorer, type FileExplorerHandle } from "@legioncode/client-ui";
import type { CheckoutTurnIdentity } from "../services/api/checkoutReads";
import { useCheckoutFileList } from "./useCheckoutFileList";

export type { FileExplorerHandle } from "@legioncode/client-ui";
interface FileExplorerProps {
  sessionId: string;
  runId: string;
  checkoutTurn?: CheckoutTurnIdentity;
  onFileClick?: (path: string) => void;
  filterQuery?: string;
}

export const FileExplorer = forwardRef<FileExplorerHandle, FileExplorerProps>(
  ({ sessionId, runId, checkoutTurn, onFileClick, filterQuery }, ref) => {
    const checkout = useCheckoutFileList({ sessionId, runId, checkoutTurn });
    return <SharedFileExplorer
      ref={ref}
      {...checkout}
      onFileClick={onFileClick}
      filterQuery={filterQuery}
    />;
  },
);
FileExplorer.displayName = "FileExplorer";
