import { ChevronRight } from "lucide-react";
import { useRef, useState } from "react";
import { useAppAccount } from "./AccountProvider.js";

export function DeleteAccount({ disabled }: { disabled: boolean }) {
  const account = useAppAccount();
  const dialog = useRef<HTMLDialogElement>(null);
  const [confirmation, setConfirmation] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  if (!account?.deleteAccount) return null;
  const { user, offline, deleteAccount } = account;
  const blocked = disabled || pending || offline;

  async function submit() {
    if (blocked || confirmation !== "DELETE") return;
    setPending(true);
    setError("");
    try {
      const result = await deleteAccount(confirmation);
      if (result === "deleted") {
        dialog.current?.close();
        return;
      }
      setError(result === "active"
        ? "Stop your active Cloud tasks or wait for them to finish, then try again."
        : "Your session changed. Sign in again to confirm your account.");
    } catch {
      setError("Couldn’t confirm deletion. Check your connection and refresh your account before trying again.");
    } finally {
      setPending(false);
      setConfirmation("");
    }
  }

  return <details className="lc-preference-rows lc-account-advanced">
    <summary className="lc-preference-row" tabIndex={0}>
      Advanced settings <ChevronRight size={16} aria-hidden />
    </summary>
    <div className="lc-preference-row" data-setting="delete-account">
      <div className="lc-preference-copy">
        <span>Delete account</span>
        <p>{offline ? "Go online to delete your account." : "Permanently remove your account and Cloud data."}</p>
      </div>
      <button type="button" className="lc-key-action lc-account-delete" disabled={blocked}
        aria-label="Delete account" onClick={() => {
          setConfirmation("");
          setError("");
          dialog.current?.showModal();
        }}>Delete</button>
      <dialog ref={dialog} className="lc-dialog-surface lc-restore-dialog lc-account-confirm" aria-labelledby="lc-delete-title"
        aria-describedby="lc-delete-impact" onCancel={event => { if (pending) event.preventDefault(); }}>
        <h3 id="lc-delete-title">Delete account?</h3>
        <p id="lc-delete-impact">This permanently deletes the LegionCode account for <strong>{user.email || user.login}</strong>,
          including Cloud chats and workspaces. All sessions will end. This can’t be undone.</p>
        <p>Local project files stay on your device. A new account won’t reopen your old local history.</p>
        <label>Type <strong>DELETE</strong> to confirm
          <input className="lc-dialog-control" value={confirmation} onChange={event => setConfirmation(event.currentTarget.value)}
            disabled={pending} autoComplete="off" spellCheck={false} />
        </label>
        {error && <p role="alert">{error}</p>}
        <div>
          <button type="button" className="lc-dialog-button" disabled={pending} onClick={() => dialog.current?.close()}>Cancel</button>
          <button type="button" disabled={blocked || confirmation !== "DELETE"} onClick={() => void submit()}>
            {pending ? "Deleting…" : "Delete account"}
          </button>
        </div>
      </dialog>
    </div>
  </details>;
}
