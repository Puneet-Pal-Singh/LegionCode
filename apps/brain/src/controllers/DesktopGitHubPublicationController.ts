import { getAuthenticatedUserSession } from "../services/AuthService";
import { hasPrivateAlphaAccess } from "../services/auth/PrivateAlphaAccessPolicy";
import {
  desktopGitHubCustodyBodyLimit,
  desktopGitHubCustodyReady,
  desktopGitHubCustodyRequestSchema,
  desktopGitHubCustodyStatusSchema,
  desktopGitHubPublicationResponse as json,
} from "../services/github/DesktopGitHubPublicationCustody";
import { readBoundedGitHubPublicationJson } from "../services/github/GitHubInstallationCredentials";
import type { Env } from "../types/ai";

export const DesktopGitHubPublicationController = {
  async request(request: Request, env: Env, context?: ExecutionContext): Promise<Response> {
    if (!isNativePublicationRequest(request)) return json(403, { error: "request_denied" });
    let payload: unknown;
    try {
      payload = await readBoundedGitHubPublicationJson(
        request.body, desktopGitHubCustodyBodyLimit,
        AbortSignal.any([request.signal, AbortSignal.timeout(10_000)]),
      );
    } catch {
      return json(400, { error: "invalid_request" });
    }
    const status = desktopGitHubCustodyStatusSchema.safeParse(payload);
    const operation = desktopGitHubCustodyRequestSchema.safeParse(payload);
    if (!status.success && !operation.success) return json(400, { error: "invalid_request" });
    try {
      if (status.success) {
        const auth = await getAuthenticatedUserSession(request, env, { warnOnMissingCookie: false });
        if (!auth) return json(401, { error: "authentication_required" });
        if (auth.userId !== status.data.userId || !hasPrivateAlphaAccess(auth.session.login, env))
          return json(403, { error: "access_denied" });
        return desktopGitHubCustodyReady(env)
          ? json(200, { available: true })
          : json(503, { error: "issuer_unavailable" });
      }

      const custody = env.DESKTOP_GITHUB_PUBLICATION_CUSTODY;
      if (!operation.success || !custody) return json(503, { error: "issuer_unavailable" });
      const input = operation.data;
      // One canonical account and operation ID retain the same tombstone across login changes.
      const key = JSON.stringify([input.userId, input.operationId]);
      const cookie = request.headers.get("Cookie");
      const response = custody.get(custody.idFromName(key)).fetch("https://desktop-publication.internal/dispatch", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
        body: JSON.stringify(input),
      });
      // No delivery assumption from this HTTP response. The Durable Object keeps its alarm.
      context?.waitUntil(response.then(() => undefined, () => undefined));
      return await response;
    } catch {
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
