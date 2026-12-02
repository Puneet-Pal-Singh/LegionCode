import { decryptToken } from "@legioncode/github-bridge";
import { z } from "zod";
import { getAuthenticatedUserSession } from "../services/AuthService";
import { hasPrivateAlphaAccess } from "../services/auth/PrivateAlphaAccessPolicy";
import {
  DesktopGitHubPublicationTargetSchema,
  GitHubPublicationAccessDenied,
  issueGitHubInstallationCredential,
  readBoundedGitHubPublicationJson,
  readGitHubPublicationConfiguration,
  revokeGitHubInstallationCredential,
} from "../services/github/GitHubInstallationCredentials";
import type { Env } from "../types/ai";

const POST_BODY_LIMIT = 2_048;
const REQUEST_TIMEOUT_MS = 25_000;
const userId = z.string().min(1).max(256).regex(/^[^\u0000-\u001f\u007f]+$/u);
const statusSchema = z.object({ operation: z.literal("status"), userId }).strict();
const issueSchema = DesktopGitHubPublicationTargetSchema.extend({ userId }).strict();
const requestSchema = z.union([statusSchema, issueSchema]);

export const DesktopGitHubPublicationController = {
  async request(request: Request, env: Env, context?: ExecutionContext): Promise<Response> {
    if (!isNativePublicationRequest(request)) return json(403, { error: "request_denied" });
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
    let payload: z.infer<typeof requestSchema>;
    try {
      const body = await readBoundedGitHubPublicationJson(request.body, POST_BODY_LIMIT, signal);
      payload = requestSchema.parse(body);
    } catch {
      return json(400, { error: "invalid_request" });
    }

    try {
      const auth = await getAuthenticatedUserSession(request, env, { warnOnMissingCookie: false });
      if (!auth) return json(401, { error: "authentication_required" });
      if (auth.userId !== payload.userId || !hasPrivateAlphaAccess(auth.session.login, env))
        return json(403, { error: "access_denied" });

      const configuration = readGitHubPublicationConfiguration(env);
      if (!configuration) return json(503, { error: "issuer_unavailable" });
      signal.throwIfAborted();
      if ("operation" in payload) return json(200, { available: true });

      const encryptedToken = auth.session.encryptedToken;
      const requireCurrentSession = async () => {
        signal.throwIfAborted();
        const current = await getAuthenticatedUserSession(request, env, { warnOnMissingCookie: false });
        const saved = current?.session.encryptedToken;
        if (!current || current.userId !== auth.userId || !saved ||
            saved.ciphertext !== encryptedToken.ciphertext || saved.iv !== encryptedToken.iv || saved.tag !== encryptedToken.tag ||
            !hasPrivateAlphaAccess(current.session.login, env))
          throw new GitHubPublicationAccessDenied();
      };
      const { accountId, repositoryId, owner, name } = payload;
      const target = { accountId, repositoryId, owner, name };
      const oauthToken = await decryptToken(encryptedToken, env.GITHUB_TOKEN_ENCRYPTION_KEY);
      const response = (async () => {
        const credential = await issueGitHubInstallationCredential({
          configuration, target, oauthToken, sessionScopes: auth.session.githubScopes, env, signal,
          requireCurrentSession,
        });
        if (signal.aborted) {
          await revokeGitHubInstallationCredential(credential.token);
          signal.throwIfAborted();
        }
        return json(200, { ...credential, ...target });
      })();
      // Keep the original issuance and any cleanup alive if the connection drops.
      context?.waitUntil(response.then(() => undefined, () => undefined));
      return await response;
    } catch (error) {
      if (error instanceof GitHubPublicationAccessDenied)
        return json(403, { error: "access_denied" });
      return json(503, { error: "issuer_unavailable" });
    }
  },
};

function isNativePublicationRequest(request: Request): boolean {
  const fetchSite = request.headers.get("Sec-Fetch-Site");
  const mediaType = request.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase();
  return request.method === "POST" && mediaType === "application/json" &&
    request.headers.get("X-LegionCode-Desktop-Publication") === "1" &&
    !request.headers.has("Origin") && (fetchSite === null || fetchSite === "none");
}

function json(status: number, payload: object): Response {
  // The native session loan has no browser CORS surface and never enters cache.
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Cache-Control": "no-store, private",
      "Content-Type": "application/json; charset=utf-8",
      "Cross-Origin-Resource-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
