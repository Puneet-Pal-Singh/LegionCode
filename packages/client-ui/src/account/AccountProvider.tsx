import { createContext, useContext, useState, type ReactNode } from "react";
import type { AppAccount, SignInProvider } from "@repo/shared-types";
import type { AccountDeletionResult, AppServerClient } from "@legioncode/sdk";
import { SignOutDialog } from "./SignOutDialog.js";

export interface AccountActions {
  user: AppAccount;
  offline?: boolean;
  busy?: boolean;
  error?: string | null;
  refresh(): Promise<unknown>;
  link(provider: SignInProvider): Promise<unknown> | void;
  remove(method: SignInProvider | "repositories"): Promise<unknown>;
  connectGit(): Promise<unknown> | void;
  deleteAccount?(confirmation: "DELETE"): Promise<AccountDeletionResult>;
  logout(): Promise<unknown>;
  cloudClient(): AppServerClient;
}

const Context = createContext<(AccountActions & { requestLogout(): void }) | null>(null);

export function hasRepositoryScope(user: AppAccount) {
  return user.githubScopes?.some(scope => scope === "repo" || scope === "public_repo");
}

export function useAppAccount() {
  return useContext(Context);
}

export function AccountProvider({ actions, children }: { actions: AccountActions; children: ReactNode }) {
  const [signingOut, setSigningOut] = useState(false);
  return <Context.Provider value={{ ...actions, requestLogout: () => setSigningOut(true) }}>
    {children}
    {signingOut && <SignOutDialog actions={actions} close={() => setSigningOut(false)} />}
  </Context.Provider>;
}
