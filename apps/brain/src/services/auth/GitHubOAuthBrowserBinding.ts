export const GITHUB_OAUTH_TTL_SECONDS = 600;
const OAUTH_COOKIE = "__Host-legioncode_github_oauth";

export async function githubOAuthCodeChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/u, "");
}

export function readGitHubOAuthVerifier(request: Request): string | undefined {
  const cookie = request.headers.get("Cookie");
  return cookie?.match(/(?:^|;\s*)__Host-legioncode_github_oauth=([a-f0-9]{64})(?:;|$)/u)?.[1];
}

export function githubOAuthVerifierCookie(verifier: string): string {
  const maxAge = verifier ? GITHUB_OAUTH_TTL_SECONDS : 0;
  return `${OAUTH_COOKIE}=${verifier}; Max-Age=${maxAge}; Path=/; HttpOnly; Secure; SameSite=Lax`;
}
