import type { ProviderIdentity } from "@repo/persistence";
import { verifyState } from "@legioncode/github-bridge";
import type { Env } from "../../types/ai";
import { getAuthenticatedUserSession } from "../AuthService";
import type { OAuthLoginState } from "./AccountOAuth";
import { githubOAuthCodeChallenge, readGitHubOAuthVerifier } from "./GitHubOAuthBrowserBinding";

interface PendingLink {
  identity: ProviderIdentity;
  session: OAuthLoginState;
  expires: number;
}

export async function savePendingLink(env: Env, session: OAuthLoginState, identity: ProviderIdentity) {
  const key = crypto.randomUUID();
  const id = "link:" + key;
  const pending: PendingLink = { identity, session, expires: Date.now() + 300000 };
  await env.SESSIONS.put(id, JSON.stringify(pending), { expirationTtl: 300 });
  return key;
}

export async function readPendingLink(request: Request, env: Env, linkKey: string) {
  const verifier = readGitHubOAuthVerifier(request);
  if (!verifier) return null;
  const challenge = await githubOAuthCodeChallenge(verifier);
  const id = "link:" + linkKey;
  const pending = await env.SESSIONS.get<PendingLink>(id, "json");
  if (!pending || pending.expires <= Date.now() ||
      !verifyState(challenge, pending.session.codeChallenge)) return null;
  const auth = await getAuthenticatedUserSession(request, env);
  if (!auth || auth.userId !== pending.session.owner) return null;
  return { ...pending, auth, id };
}
