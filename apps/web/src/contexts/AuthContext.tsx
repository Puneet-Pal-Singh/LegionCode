import { deleteHostedAccount, type AccountDeletionResult } from "@legioncode/sdk";
import { getBrainHttpBase } from "../lib/platform-endpoints.js";
import { ProviderStore } from "../services/provider/ProviderStore";
import { bindHostedAccount } from "../services/api/appServerClient";
import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useRef,
} from "react";
import * as GitHubService from "../services/GitHubService";
import type { GitHubUser } from "../services/GitHubService";

interface AuthContextType {
  isAuthenticated: boolean;
  user: GitHubUser | null;
  isLoading: boolean;
  hasVerifiedSession: boolean;
  sessionCheckError: string | null;
  login: (reauthorize?: boolean) => void;
  logout: () => Promise<void>;
  deleteAccount: (confirmation: "DELETE") => Promise<AccountDeletionResult>;
  refreshSession: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [user, setUser] = useState<GitHubUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [hasVerifiedSession, setHasVerifiedSession] = useState(false);
  const [sessionCheckError, setSessionCheckError] = useState<string | null>(null);
  const checkSessionInFlightRef = useRef<{
    token: symbol;
    promise: Promise<void>;
  } | null>(null);
  const authGenerationRef = useRef(0);
  const identity = useRef<string | null | undefined>(undefined);
  const channel = useRef<BroadcastChannel | null>(null);

  const clearAccount = useCallback(() => {
    authGenerationRef.current += 1;
    checkSessionInFlightRef.current = null;
    setIsLoading(true);
    setIsAuthenticated(false);
    setUser(null);
    ProviderStore.getInstance().reset();
    window.location.replace(window.location.pathname);
  }, []);

  const checkSession = useCallback(async () => {
    if (checkSessionInFlightRef.current) {
      return checkSessionInFlightRef.current.promise;
    }
    const generation = authGenerationRef.current;
    const token = Symbol();
    const request = (async () => {
      try {
        const session = await GitHubService.getSession();
        if (generation !== authGenerationRef.current) return;
        const next = session.user?.id ?? null;
        if (identity.current && identity.current !== next) {
          clearAccount();
          return;
        }
        if (next) bindHostedAccount(next);
        if (identity.current === undefined) channel.current?.postMessage("revalidate");
        identity.current = next;
        setIsAuthenticated(session.authenticated);
        setUser(session.authenticated ? session.user : null);
        setSessionCheckError(null);
        setHasVerifiedSession(true);
      } catch (error) {
        if (generation !== authGenerationRef.current) return;
        if (identity.current) ProviderStore.getInstance().reset();
        setSessionCheckError(
          error instanceof Error ? error.message : "Session check unavailable",
        );
      } finally {
        if (checkSessionInFlightRef.current?.token === token) {
          checkSessionInFlightRef.current = null;
          setIsLoading(false);
        }
      }
    })();
    checkSessionInFlightRef.current = { token, promise: request };
    return request;
  }, [clearAccount]);

  useEffect(() => {
    GitHubService.handleOAuthCallback();
    const refresh = () => { void checkSession(); };
    if (typeof BroadcastChannel !== "undefined") {
      channel.current = new BroadcastChannel("legioncode-account");
      channel.current.onmessage = refresh;
    }
    const timer = window.setInterval(refresh, 120000);
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
    window.addEventListener("online", refresh);
    refresh();
    return () => {
      channel.current?.close();
      channel.current = null;
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pageshow", refresh);
      window.removeEventListener("online", refresh);
    };
  }, [checkSession]);

  const login = useCallback((reauthorize = false) => {
    if (reauthorize) {
      GitHubService.initiateGitHubReauthorization();
      return;
    }
    GitHubService.beginSignIn("github");
  }, []);

  const endSession = useCallback(() => {
    channel.current?.postMessage("revalidate");
    clearAccount();
  }, [clearAccount]);

  const logout = useCallback(async () => {
    await GitHubService.logout();
    endSession();
  }, [endSession]);

  const deleteAccount = useCallback(async (confirmation: "DELETE") => {
    if (!user || identity.current !== user.id) return "changed" as const;
    const result = await deleteHostedAccount(getBrainHttpBase(), fetch, user.id, confirmation);
    if (result === "deleted") endSession();
    return result;
  }, [user, endSession]);

  const refreshSession = useCallback(async () => {
    await checkSession();
  }, [checkSession]);

  return (
    <AuthContext.Provider
      value={{
        isAuthenticated,
        user,
        isLoading,
        hasVerifiedSession,
        sessionCheckError,
        login,
        logout,
        deleteAccount,
        refreshSession,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
