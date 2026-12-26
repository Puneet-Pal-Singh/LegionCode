import { type PullRequestCommand } from "@legioncode/execution-engine/runtime/tools/PullRequestTools";
import { runPullRequestAction, verifiedPullRequestResult } from "@legioncode/github-bridge";
import { net, type Session } from "electron";
import { createHmac, randomBytes } from "node:crypto";
import { z } from "zod";
import type { HostedRequestScope } from "../shared/hosted-request";
import type { DesktopHostedAccount } from "./hosted-account";
import { DESKTOP_HOSTED_TARGET } from "./hosted-target";
import type { DesktopLocalGitHubRepositoryReads } from "./local-github-publish-host";
import {
  PublicationCredentialClosureUnconfirmed,
  type LocalGitHubPublishTarget,
} from "./local-github-publish-operation";

const issuerUrl = `${DESKTOP_HOSTED_TARGET.brainOrigin}/desktop/local-publication/installation-token`;
const revokeUrl = "https://api.github.com/installation/token";
const maxResponseBytes = 8 * 1024;
const maxRepositoryReadBytes = 256 * 1024;
const requestDeadlineMs = 25_000;
const handoffDeadlineMs = 10_000;
const tokenSchema = z.string().regex(/^[A-Za-z0-9_.-]{8,1024}(?![\s\S])/u);
const numericId = z.number().int().safe().positive();
const ownerName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}(?![\s\S])/u);
const repositoryName = z.string().regex(/^[A-Za-z0-9_.-]{1,100}(?![\s\S])/u)
  .refine((name) => name !== "." && name !== "..");
const gitSha = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})(?![\s\S])/u);
const repositoryReadSchema = z.object({
  accountId: numericId, repositoryId: numericId, owner: ownerName, name: repositoryName, writable: z.literal(true),
}).strict();
const branchReadSchema = z.object({ sha: gitSha.nullable() }).strict();
const pullRequestSummarySchema = z.object({ number: numericId, state: z.enum(["open", "closed"]) }).strict();
const pullRequestRefSchema = z.object({
  repositoryId: numericId.nullable(), branch: z.string().min(1).max(240), sha: gitSha,
}).strict();
const pullRequestReadSchema = pullRequestSummarySchema.extend({
  htmlUrl: z.string().max(512),
  draft: z.boolean(),
  title: z.string().min(1).max(256),
  body: z.string().max(32_768),
  base: pullRequestRefSchema,
  head: pullRequestRefSchema,
}).strict();
const availabilitySchema = z.object({ available: z.literal(true), publicationProtocol: z.literal(2) }).strict();
const timestamp = z.string().datetime({ offset: true });
const offerSchema = z.object({
  offerChallenge: z.string().regex(/^[a-f0-9]{64}(?![\s\S])/u),
  expiresAt: timestamp,
  ackBy: timestamp,
  accountId: z.number().safe().int().positive(),
  repositoryId: z.number().safe().int().positive(),
  owner: z.string().min(1).max(39),
  name: z.string().min(1).max(100),
}).strict();
const armedSchema = z.object({ armed: z.literal(true), useUntil: timestamp, token: tokenSchema }).strict();
const closedSchema = z.object({ closed: z.literal(true) }).strict();

/** Main owns the issued token through revocation. Its caller only receives the operation result. */
export class LocalPublicationCredentials {
  constructor(private readonly account: Pick<DesktopHostedAccount, "currentScope" | "run" | "runWithScopeCheck">) {}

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

  repositoryReads(currentScope: () => HostedRequestScope): DesktopLocalGitHubRepositoryReads {
    const read = <T>(payload: object, schema: z.ZodType<T>, signal: AbortSignal): Promise<T> => {
      const scope = currentScope();
      return this.account.run(scope, async (session) => schema.parse(
        await requestIssuer(session, { ...payload, userId: scope.accountId },
          AbortSignal.any([signal, AbortSignal.timeout(requestDeadlineMs)]), maxRepositoryReadBytes),
      ));
    };
    return {
      async inspectDestination(destination, signal) {
        const repo = await read({ operation: "inspect-repository", ...destination }, repositoryReadSchema, signal);
        if (repo.owner.toLowerCase() !== destination.owner.toLowerCase() ||
            repo.name.toLowerCase() !== destination.name.toLowerCase()) throw unavailable();
        return repo;
      },
      readRepository: (target, signal) =>
        read({ operation: "read-repository", ...target }, repositoryReadSchema, signal),
      readBranch: async (target, branch, signal) =>
        (await read({ operation: "read-branch", ...target, branch }, branchReadSchema, signal)).sha,
      findPullRequests: (target, branches, signal) =>
        read({ operation: "find-pull-requests", ...target, ...branches },
          z.array(pullRequestSummarySchema).max(2), signal),
      readPullRequest: (target, number, signal) =>
        read({ operation: "read-pull-request", ...target, number }, pullRequestReadSchema, signal),
    };
  }

  async pullRequest(command: PullRequestCommand, signal: AbortSignal) {
    const scope = this.currentScope();
    if (!scope) throw unavailable();
    const reads = this.repositoryReads(() => scope);
    const { accountId, repositoryId, owner, name } = await reads.inspectDestination({ owner: command.owner, name: command.repo }, signal);
    const target = { accountId, repositoryId, owner, name };
    if (command.action === "github_pr_attach") {
      const pr = await reads.readPullRequest(target, command.number, signal);
      return JSON.stringify(verifiedPullRequestResult(command, pr));
    }
    return this.borrow(scope, randomBytes(32).toString("hex"), target,
      signal, async (token, credentialSignal) => JSON.stringify(await runPullRequestAction(
        token, owner + "/" + name, command, AbortSignal.any([signal, credentialSignal]),
      )));
  }

  borrow<T>(
    scope: HostedRequestScope,
    operationId: string,
    target: LocalGitHubPublishTarget,
    signal: AbortSignal,
    use: (token: string, credentialSignal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    return this.account.runWithScopeCheck(scope, async (session, assertCurrent) => {
      signal.throwIfAborted();
      const requestKey = randomBytes(32).toString("hex");
      const identity = { userId: scope.accountId, operationId, requestKey };
      let token: string | undefined;
      try {
        // The server offers a challenge while keeping the credential in custody.
        const offer = offerSchema.safeParse(await requestIssuer(session,
          { operation: "mint", ...identity, ...target }, AbortSignal.timeout(requestDeadlineMs)));
        if (!offer.success || offer.data.accountId !== target.accountId ||
            offer.data.repositoryId !== target.repositoryId ||
            offer.data.owner !== target.owner || offer.data.name !== target.name) throw unavailable();
        const expiresAt = Date.parse(offer.data.expiresAt);
        const ackBy = Date.parse(offer.data.ackBy);
        const now = Date.now();
        const remaining = expiresAt - now;
        if (!Number.isFinite(remaining) || remaining < 60_000 || remaining > 3_660_000 ||
            !Number.isFinite(ackBy) || ackBy <= now || ackBy >= expiresAt) throw unavailable();
        assertCurrent();
        signal.throwIfAborted();
        const proof = createHmac("sha256", Buffer.from(requestKey, "hex"))
          .update(`legioncode:desktop-publish:ack:v2\n${operationId}\n${offer.data.offerChallenge}`)
          .digest("hex");
        // Retain the original ACK response even if the initiating window closes.
        const response = await requestIssuer(session, { operation: "ack", ...identity, proof },
          AbortSignal.timeout(handoffDeadlineMs));
        const candidate = z.object({ token: tokenSchema }).safeParse(response);
        if (candidate.success) token = candidate.data.token;
        const armed = armedSchema.safeParse(response);
        if (!armed.success || !token) throw unavailable();
        const useUntil = Date.parse(armed.data.useUntil);
        const duration = useUntil - Date.now();
        if (!Number.isFinite(duration) || duration <= 0 || useUntil > expiresAt) throw unavailable();
        assertCurrent();
        signal.throwIfAborted();
        return await use(token, AbortSignal.timeout(duration));
      } finally {
        try {
          const closed = closedSchema.safeParse(await requestIssuer(session, { operation: "close", ...identity },
            AbortSignal.timeout(handoffDeadlineMs)));
          if (!closed.success) throw unavailable();
        } catch {
          // Close does not depend on the caller's cancelled operation. If the
          // issuer cannot confirm it, retire any bearer this process received.
          if (!token) throw new PublicationCredentialClosureUnconfirmed();
          await revokeInstallationCredential(token).catch(() => {
            throw new PublicationCredentialClosureUnconfirmed();
          });
        }
      }
    });
  }
}

function requestIssuer(
  session: Session, payload: object, signal: AbortSignal, responseLimit = maxResponseBytes,
): Promise<unknown> {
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
        if (settled || total + chunk.length > responseLimit) {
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
