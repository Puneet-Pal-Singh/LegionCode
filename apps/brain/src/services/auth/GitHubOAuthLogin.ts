import { generateAuthUrl, generateState } from "@legioncode/github-bridge";
import { errorResponse } from "../../http/response";
import { getCorsHeaders } from "../../lib/cors";
import type { Env } from "../../types/ai";
import {
  GITHUB_OAUTH_TTL_SECONDS,
  githubOAuthCodeChallenge,
  githubOAuthVerifierCookie,
} from "./GitHubOAuthBrowserBinding";

export interface GitHubOAuthLoginState {
  state: string;
  createdAt: number;
  codeChallenge: string;
  desktopRequestId?: string;
}

export async function beginGitHubOAuth(
  request: Request,
  env: Env,
  options: { desktopRequestId?: string; selectAccount?: boolean } = {},
): Promise<Response> {
  try {
    if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET || !env.GITHUB_REDIRECT_URI) {
      console.error("[auth/login] missing GitHub OAuth configuration");
      return errorResponse(request, env, "GitHub sign-in is unavailable", 503);
    }

    const state = generateState();
    const verifier = generateState();
    const codeChallenge = await githubOAuthCodeChallenge(verifier);
    const session: GitHubOAuthLoginState = {
      state,
      createdAt: Date.now(),
      codeChallenge,
      desktopRequestId: options.desktopRequestId,
    };

    await env.SESSIONS.put(`oauth_state:${state}`, JSON.stringify(session), {
      expirationTtl: GITHUB_OAUTH_TTL_SECONDS,
    });

    const authUrl = new URL(generateAuthUrl({
      clientId: env.GITHUB_CLIENT_ID,
      clientSecret: env.GITHUB_CLIENT_SECRET,
      redirectUri: env.GITHUB_REDIRECT_URI,
    }, state, codeChallenge));
    if (options.selectAccount) authUrl.searchParams.set("prompt", "select_account");

    return new Response(null, {
      status: options.desktopRequestId ? 303 : 302,
      headers: {
        ...getCorsHeaders(request, env),
        "Cache-Control": "no-store",
        Location: authUrl.toString(),
        "Referrer-Policy": "no-referrer",
        "Set-Cookie": githubOAuthVerifierCookie(verifier),
      },
    });
  } catch {
    console.error("[auth/login] failed to initiate GitHub OAuth");
    return errorResponse(request, env, "Failed to initiate authentication", 500);
  }
}
