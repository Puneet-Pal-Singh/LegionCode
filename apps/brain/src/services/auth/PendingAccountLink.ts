import type { ProviderIdentity } from "@repo/persistence";
import { verifyState } from "@legioncode/github-bridge";
import type { Env } from "../../types/ai";
import { getAuthenticatedUserSession } from "../AuthService";
import type { OAuthLoginState } from "./AccountOAuth";
import { githubOAuthCodeChallenge, readGitHubOAuthVerifier } from "./GitHubOAuthBrowserBinding";

interface PendingLink {
  identity: ProviderIdentity;
  session: OAuthLoginState;
  key: string;
  expires: number;
}

function isRepositoryReview(session: OAuthLoginState) {
  return session.intent === "reauthorize" && !session.desktopRequestId;
}

// Web Agents can find its pending review only through the API's HttpOnly
// browser binding. A separate form key ties approval to the displayed account.
function reviewId(challenge: string) {
  return "repository-review:" + challenge;
}

export async function savePendingLink(env: Env, session: OAuthLoginState, identity: ProviderIdentity) {
  const key = crypto.randomUUID();
  const review = isRepositoryReview(session);
  const id = review ? reviewId(session.codeChallenge) : "link:" + key;
  const pending: PendingLink = { identity, session, key, expires: Date.now() + 300000 };
  await env.SESSIONS.put(id, JSON.stringify(pending), { expirationTtl: 300 });
  return { key, review };
}

export async function readPendingLink(request: Request, env: Env, linkKey?: string) {
  const verifier = readGitHubOAuthVerifier(request);
  if (!verifier) return null;
  const challenge = await githubOAuthCodeChallenge(verifier);
  const review = linkKey === undefined;
  const id = review ? reviewId(challenge) : "link:" + linkKey;
  const pending = await env.SESSIONS.get<PendingLink>(id, "json");
  if (!pending || pending.expires <= Date.now() ||
      !verifyState(challenge, pending.session.codeChallenge) ||
      isRepositoryReview(pending.session) !== review) return null;
  const auth = await getAuthenticatedUserSession(request, env);
  if (!auth || auth.userId !== pending.session.owner) return null;
  if (review && (pending.identity.provider !== "github" || !pending.identity.grant ||
      !auth.session.providers?.includes("github"))) return null;
  return { ...pending, auth, id };
}
