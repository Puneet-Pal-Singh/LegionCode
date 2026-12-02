import { net, type Session } from "electron";
import { z } from "zod";
import type { HostedRequestScope } from "../shared/hosted-request";
import type { DesktopHostedAccount } from "./hosted-account";
import { DESKTOP_HOSTED_TARGET } from "./hosted-target";
import type { LocalGitHubPublishTarget } from "./local-github-publish-operation";

const issuerUrl = `${DESKTOP_HOSTED_TARGET.brainOrigin}/desktop/local-publication/installation-token`;
const revokeUrl = "https://api.github.com/installation/token";
const maxResponseBytes = 8 * 1024;
const requestDeadlineMs = 25_000;
const tokenSchema = z.string().regex(/^[A-Za-z0-9_.-]{8,1024}(?![\s\S])/u);
const availabilitySchema = z.object({ available: z.literal(true) }).strict();
const issuedTokenSchema = z.object({
  token: tokenSchema,
  expiresAt: z.string().datetime({ offset: true }),
  accountId: z.number().safe().int().positive(),
  repositoryId: z.number().safe().int().positive(),
  owner: z.string().min(1).max(39),
  name: z.string().min(1).max(100),
}).strict();

/** Main owns the issued token through revocation. Its caller only receives the operation result. */
export class LocalPublicationCredentials {
  constructor(private readonly account: Pick<DesktopHostedAccount, "currentScope" | "run">) {}

  currentScope(): HostedRequestScope | null {
    return this.account.currentScope();
  }

  async available(scope: HostedRequestScope, signal: AbortSignal): Promise<boolean> {
    try {
      return await this.account.run(scope, async (session) => availabilitySchema.safeParse(
        await requestIssuer(session, { operation: "status", userId: scope.accountId },
          AbortSignal.any([signal, AbortSignal.timeout(requestDeadlineMs)])),
      ).success);
    } catch {
      return false;
    }
  }

  borrow<T>(
    scope: HostedRequestScope,
    target: LocalGitHubPublishTarget,
    signal: AbortSignal,
    use: (token: string) => Promise<T>,
  ): Promise<T> {
    return this.account.run(scope, async (session, assertCurrent) => {
      signal.throwIfAborted();
      // Once issuance has started, settle the original response even if the UI closes.
      // A returned token must be revoked whether or not it was handed to Git.
      const response = await requestIssuer(session, {
        userId: scope.accountId,
        accountId: target.accountId,
        repositoryId: target.repositoryId,
        owner: target.owner,
        name: target.name,
      }, AbortSignal.timeout(requestDeadlineMs));
      const candidate = z.object({ token: tokenSchema }).safeParse(response);
      if (!candidate.success) throw unavailable();

      const { token } = candidate.data;
      try {
        const issued = issuedTokenSchema.safeParse(response);
        if (!issued.success || issued.data.accountId !== target.accountId ||
            issued.data.repositoryId !== target.repositoryId ||
            issued.data.owner !== target.owner || issued.data.name !== target.name) throw unavailable();
        const remaining = Date.parse(issued.data.expiresAt) - Date.now();
        if (!Number.isFinite(remaining) || remaining < 60_000 || remaining > 3_660_000) throw unavailable();
        assertCurrent();
        signal.throwIfAborted();
        return await use(token);
      } finally {
        await revokeInstallationCredential(token);
      }
    });
  }
}

function requestIssuer(session: Session, payload: object, signal: AbortSignal): Promise<unknown> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const request = net.request({
      method: "POST", url: issuerUrl, session, useSessionCookies: true,
      redirect: "error", cache: "no-store", bypassCustomProtocolHandlers: true,
    });
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const finish = (complete: boolean) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", fail);
      let body: Buffer | undefined;
      try {
        if (!complete || signal.aborted) throw unavailable();
        body = Buffer.concat(chunks, total);
        resolve(JSON.parse(body.toString("utf8")));
      } catch {
        reject(unavailable());
      } finally {
        body?.fill(0);
        for (const chunk of chunks) chunk.fill(0);
      }
    };
    const fail = () => {
      if (settled) return;
      finish(false);
      request.abort();
    };

    signal.addEventListener("abort", fail, { once: true });
    request.on("login", (_authInfo, callback) => callback());
    request.on("error", fail);
    request.on("abort", () => finish(false));
    request.once("response", (response) => {
      const contentType = response.headers["content-type"];
      const type = Array.isArray(contentType) ? contentType[0] : contentType;
      if (response.statusCode !== 200 || !/^application\/json(?:\s*;|$)/i.test(type ?? "")) {
        fail();
        return;
      }
      response.on("error", fail);
      response.on("aborted", fail);
      response.on("data", (chunk: Buffer) => {
        if (settled || total + chunk.length > maxResponseBytes) {
          chunk.fill(0);
          fail();
          return;
        }
        total += chunk.length;
        chunks.push(chunk);
      });
      // ClientRequest is also the upload stream. Its close does not prove the
      // response arrived, so wait for the response body itself to finish.
      response.once("end", () => finish(true));
    });
    try {
      request.setHeader("Content-Type", "application/json");
      request.setHeader("X-LegionCode-Desktop-Publication", "1");
      request.end(JSON.stringify(payload));
    } catch {
      fail();
    }
  });
}

async function revokeInstallationCredential(token: string): Promise<void> {
  const response = await net.fetch(revokeUrl, {
    method: "DELETE",
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
    },
  }).catch(() => { throw unavailable(); });
  await response.body?.cancel();
  if (response.status !== 204) throw unavailable();
}

function unavailable(): Error {
  return new Error("The GitHub publication credential is unavailable");
}
