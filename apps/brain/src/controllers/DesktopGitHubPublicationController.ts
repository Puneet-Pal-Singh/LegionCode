import { getAuthenticatedUserSession } from "../services/AuthService";
import { hasPrivateAlphaAccess } from "../services/auth/PrivateAlphaAccessPolicy";
import {
  desktopGitHubCustodyBodyLimit,
  desktopGitHubCustodyReady,
  desktopGitHubCustodyRequestSchema,
  desktopGitHubCustodyStatusSchema,
  desktopGitHubPublicationResponse as json,
} from "../services/github/DesktopGitHubPublicationCustody";
import {
  GitHubPublicationAccessDenied,
  readBoundedGitHubPublicationJson,
} from "../services/github/GitHubInstallationCredentials";
import {
  desktopGitHubPublicationReadSchema,
  readDesktopGitHubPublication,
} from "../services/github/DesktopGitHubPublicationReads";
import type { Env } from "../types/ai";

const requestSchema = desktopGitHubCustodyStatusSchema
  .or(desktopGitHubCustodyRequestSchema).or(desktopGitHubPublicationReadSchema);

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
    const parsed = requestSchema.safeParse(payload);
    if (!parsed.success) return json(400, { error: "invalid_request" });
    const input = parsed.data;
    try {
      const cookie = request.headers.get("Cookie");
      if (!cookie) return json(401, { error: "authentication_required" });
      const auth = await getAuthenticatedUserSession(request, env, { warnOnMissingCookie: false });
      if (!auth) return json(401, { error: "authentication_required" });
      if (auth.userId !== input.userId || !hasPrivateAlphaAccess(auth.session.login, env))
        return json(403, { error: "access_denied" });

      if (input.operation === "status") {
        return desktopGitHubCustodyReady(env)
          ? json(200, { available: true, publicationProtocol: 2 })
          : json(503, { error: "issuer_unavailable" });
      }

      if (input.operation !== "mint" && input.operation !== "ack" && input.operation !== "close") {
        return json(200, await readDesktopGitHubPublication(input, request, auth.session, env));
      }

      const custody = env.DESKTOP_GITHUB_PUBLICATION_CUSTODY;
      if (!custody) return json(503, { error: "issuer_unavailable" });
      // One canonical account and operation ID retain the same tombstone across login changes.
      const key = JSON.stringify([auth.userId, input.operationId]);
      const response = custody.get(custody.idFromName(key)).fetch("https://desktop-publication.internal/dispatch", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify(input),
      });
      // No delivery assumption from this HTTP response. The Durable Object keeps its alarm.
      context?.waitUntil(response.then(() => undefined, () => undefined));
      const issued = await response;
      // The namespace returns a Workers Response. Relay its controlled JSON
      // bytes through the router's Response while keeping the private headers.
      return json(issued.status, await issued.arrayBuffer());
    } catch (error) {
      if (error instanceof GitHubPublicationAccessDenied) return json(403, { error: "access_denied" });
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
