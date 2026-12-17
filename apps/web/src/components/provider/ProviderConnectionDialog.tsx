import { getProviderRecoveryAdvice } from "../../lib/provider-recovery.js";
import {
  ConnectProviderChooser,
  type ConnectProviderChooserProps,
} from "./ConnectProviderChooser.js";

interface ProviderConnectionDialogProps extends ConnectProviderChooserProps {
  onClose: () => void;
  statusError?: string | null;
}

/** Standalone connection surface shared by settings and the composer. */
export function ProviderConnectionDialog({
  onClose,
  statusError,
  catalog,
  error,
  success,
  isConnecting,
  initialSelectedProviderId,
  onConnect,
  onErrorClear,
}: ProviderConnectionDialogProps): React.ReactElement {
  const recovery = getProviderRecoveryAdvice(statusError);
  return (
    <div
      data-testid="provider-dialog-overlay"
      className="ui-overlay fixed inset-0 z-50 flex items-center justify-center p-6"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
      role="presentation"
    >
      <div
        className="ui-surface-modal flex max-h-[86vh] w-full max-w-4xl flex-col overflow-hidden"
        onClick={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="connect-provider-dialog-title"
      >
        <div className="flex items-center justify-between px-7 pb-4 pt-6">
          <h2
            id="connect-provider-dialog-title"
            className="text-xl font-semibold tracking-tight"
          >
            Connect provider
          </h2>
          <button
            onClick={onClose}
            className="flex size-9 items-center justify-center rounded-md text-neutral-500 transition hover:bg-neutral-800 hover:text-neutral-300"
            aria-label="Close"
          >
            ✕
          </button>
        </div>

        <div className="overflow-auto px-7 pb-7">
          {statusError && (
            <div className="mb-4 bg-red-950/40 border border-red-800 px-4 py-3 text-red-200 text-sm space-y-1 rounded-lg">
              <p>{recovery.message}</p>
              <p className="text-xs text-red-300">{recovery.remediation}</p>
            </div>
          )}
          <ConnectProviderChooser
            catalog={catalog}
            error={error}
            success={success}
            isConnecting={isConnecting}
            presentation="plain"
            showTitle={false}
            initialSelectedProviderId={initialSelectedProviderId}
            onConnect={onConnect}
            onErrorClear={onErrorClear}
          />
        </div>
      </div>
    </div>
  );
}
