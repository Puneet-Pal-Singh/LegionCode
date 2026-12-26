export type AccountDeletionResult = "deleted" | "active" | "changed";

/** The calling host supplies its own authenticated HTTP transport. */
export async function deleteHostedAccount(
  baseUrl: string,
  send: (url: string, init: RequestInit) => Promise<Response>,
  owner: string,
  confirmation: "DELETE",
): Promise<AccountDeletionResult> {
  const response = await send(baseUrl + "/auth/delete-account", {
    method: "POST", credentials: "include", redirect: "error",
    headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(30000),
    body: JSON.stringify({ owner, confirmation }),
  });
  if (response.status === 409) return "active";
  if (response.status === 401) return "changed";
  const payload: unknown = response.ok ? await response.json() : null;
  if (!payload || typeof payload !== "object" || !("deleted" in payload) || payload.deleted !== true) {
    throw new Error("Account deletion was not confirmed");
  }
  return "deleted";
}
