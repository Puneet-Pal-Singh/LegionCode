import { openCodeReviewPermissions, reviewServer, reviewTools, type OpenCodeReviews } from "./OpenCodeReviewTools.js";
import { exportSession, verifiedTransfer, type OpenCodeContinuation } from "./OpenCodeContinuation.js";
import { captureNativePermissions, sameNativePermissions } from "./OpenCodePermissionPolicy.js";
import { HarnessSelectionSchema } from "@repo/platform-protocol";
import { setTimeout as delay } from "node:timers/promises";
import { questionAnswer } from "./OpenCodeQuestionMapper.js";
import { Model } from "@opencode/schema/model";
import { Schema } from "effect";
import type { ModelRef, SessionCreateInput } from "@opencode/client";
import type {
  HarnessDriver,
  HarnessHost,
  HarnessLiveSession,
} from "@repo/harness-core/server";
import {
  HarnessControlCommandSchema,
  HarnessQuiescenceSchema,
  HarnessSessionSchema,
  HarnessStartCommandSchema,
  type HarnessQuiescence,
  type HarnessSession,
  type HarnessStartCommand,
} from "@repo/worker-protocol";
import { OpenCodeTransportError } from "./OpenCodeClient.js";
import { OpenCodeEventMapper } from "./OpenCodeEventMapper.js";
import {
  OPENCODE_TRANSPORT,
  requireOpenCodeVersion,
} from "./OpenCodeInstallation.js";
import { OpenCodePublicFree } from "./OpenCodePublicFree.js";
import { OpenCodeServerOwner } from "./OpenCodeServerOwner.js";
import { OpenCodeSession } from "./OpenCodeSession.js";
import {
  OpenCodeSelectedApiKey,
  type OpenCodeSelectedApiKeyLease,
} from "./OpenCodeSelectedApiKey.js";

/** Concrete Node driver. Registry, journal, process enforcement and canonical lifecycle stay outside. */
export class OpenCodeV2Driver implements HarnessDriver {
  readonly kind = "opencode" as const;

  constructor(
    private readonly options: {
      readonly executable: string;
      readonly continuation?: OpenCodeContinuation;
      readonly reviews?: OpenCodeReviews;
      /** Exact canonical compatibility tag from the pinned runtime manifest. */
      readonly protocolVersion: HarnessStartCommand["selection"]["protocolVersion"];
      /** Resolve only the admitted connection/model/policy through existing authorities. */
      readonly resolveConfiguration: (command: HarnessStartCommand) => Promise<{
        readonly model: ModelRef;
        readonly agent?: string;
        readonly priorThreadTokens: number;
      }>;
      /** Borrow the selected vault key only for the original admitted process. */
      readonly acquireSelectedApiKey: (input: {
        readonly command: HarnessStartCommand;
        readonly processGeneration: string;
        readonly signal: AbortSignal;
      }) => Promise<OpenCodeSelectedApiKeyLease>;
      /** Existing policy authority resolves this exact frozen selection; never renderer/provider input. */
      readonly resolvePolicy: (command: HarnessStartCommand, reviews: boolean) => Promise<{
        readonly selection: HarnessStartCommand["selection"];
        readonly permissions: NonNullable<SessionCreateInput["permissions"]>;
      }>;
      /** Attest actual protected configuration, including agent and descendant
       * permissions, private control API and process memory, no config/plugin
       * fallback, and selected provider egress for this model and agent. */
      readonly assertEffectivePolicy: (input: {
        readonly command: HarnessStartCommand;
        readonly host: HarnessHost;
        readonly permissions: NonNullable<SessionCreateInput["permissions"]>;
        readonly model: Readonly<ModelRef>;
        readonly agent: string | undefined;
        readonly nativePid: number | null;
        readonly externalSessionId: string | null;
      }) => Promise<void>;
      /** Real full-scope and ordered native stream/drain proof. Neither process-group exit nor
       * foreground completion can attest observationIntegrity. Return unknown if the barrier is unavailable. */
      readonly proveQuiescence: (input: {
        readonly host: HarnessHost;
        readonly session: HarnessSession;
        readonly timeoutMs: number;
        /** Completed work must finish naturally; cancellation cannot be relabeled completed. */
        readonly interrupted: boolean;
      }) => Promise<HarnessQuiescence>;
    },
  ) {
    if (
      typeof options.resolvePolicy !== "function" ||
      typeof options.assertEffectivePolicy !== "function" ||
      typeof options.acquireSelectedApiKey !== "function"
    ) {
      throw new OpenCodeTransportError("policy authority unavailable", false);
    }
  }

  async open(
    input: Parameters<HarnessDriver["open"]>[0],
  ): Promise<HarnessLiveSession> {
    const command = HarnessStartCommandSchema.parse(input.command);
    const { host, signal: attemptSignal, observe } = input;
    const publicFree =
      command.selection.connectionId === "opencode-public-free";
    const reviews = this.options.reviews;
    if ((command.resumeSession && (!this.options.continuation || reviews)) || command.mode !== "start")
      throw new OpenCodeTransportError("resume capability unavailable", false);
    if (
      command.selection.harness !== this.kind ||
      command.selection.transport !== OPENCODE_TRANSPORT ||
      command.selection.billingSource !==
        (publicFree ? "external" : "api_key") ||
      command.selection.protocolVersion !== this.options.protocolVersion ||
      command.filesystemRoot !== host.workspaceRoot ||
      command.startSnapshot.turnId !== command.selection.turnId ||
      command.startSnapshot.phase !== "start"
    ) {
      throw new OpenCodeTransportError("admission binding", false);
    }
    requireOpenCodeVersion(command.selection.runtimeVersion);
    attemptSignal.throwIfAborted();
    const configuration = structuredClone(
      await this.options.resolveConfiguration(command),
    );
    if (
      !Schema.is(Schema.toEncoded(Model.Ref))(configuration?.model) ||
      (!publicFree && configuration.model.providerID === "opencode") ||
      !configuration.model.id.trim() ||
      (configuration.model.variant !== undefined &&
        !configuration.model.variant.trim()) ||
      (configuration.agent !== undefined &&
        (typeof configuration.agent !== "string" ||
          !configuration.agent.trim()))
    )
      throw new OpenCodeTransportError("model or agent configuration", false);
    // The pinned server materializes an omitted variant as "default" in receipts and events.
    const model = Object.freeze({
      ...configuration.model,
      variant: configuration.model.variant ?? "default",
    });
    if (
      !Number.isSafeInteger(configuration.priorThreadTokens) ||
      configuration.priorThreadTokens < 0
    )
      throw new OpenCodeTransportError("canonical usage baseline", false);
    const policy = structuredClone(await this.options.resolvePolicy(command, Boolean(reviews)));
    if (
      JSON.stringify(HarnessSelectionSchema.parse(policy.selection)) !==
      JSON.stringify(command.selection)
    ) {
      throw new OpenCodeTransportError("frozen policy resolution", false);
    }
    const nativePermissions = captureNativePermissions(policy.permissions);
    const assertNativeProfile = (
      nativePid: number | null,
      externalSessionId: string | null,
    ) =>
      this.options.assertEffectivePolicy({
        command,
        host,
        permissions: nativePermissions,
        model,
        agent: configuration.agent,
        nativePid,
        externalSessionId,
      });
    if (reviews && !sameNativePermissions(openCodeReviewPermissions(true), nativePermissions))
      throw new OpenCodeTransportError("review policy", false);
    const continuation = reviews ? undefined : this.options.continuation;
    const binding = (session: HarnessSession) => ({
      session, instanceDirectory: host.instanceDirectory, selection: command.selection,
    });
    const restored = command.resumeSession && continuation
      ? verifiedTransfer(await continuation.load(binding(command.resumeSession)),
          command.resumeSession.externalSessionId, host.workspaceRoot, model, nativePermissions)
      : undefined;
    let payer: OpenCodeSelectedApiKey | OpenCodePublicFree;
    try {
      await assertNativeProfile(null, null);
      attemptSignal.throwIfAborted();
      if (publicFree) {
        payer = new OpenCodePublicFree(
          command.selection,
          host.workspaceRoot,
          model,
          configuration.agent,
          nativePermissions,
          Boolean(reviews),
        );
      } else {
        payer = new OpenCodeSelectedApiKey(
          await this.options.acquireSelectedApiKey({
            command,
            processGeneration: host.processGeneration,
            signal: attemptSignal,
          }),
          command.selection,
          host.workspaceRoot,
          model,
        );
        await payer.authorize(attemptSignal);
      }
    } catch {
      throw new OpenCodeTransportError("selected credential authority", false);
    }
    const revocation =
      payer instanceof OpenCodeSelectedApiKey
        ? payer.revocationSignal
        : undefined;
    const signal = revocation
      ? AbortSignal.any([attemptSignal, revocation])
      : attemptSignal;
    let profileCleanup: Promise<unknown> | undefined;
    const stopProfile = () => {
      host.fence();
      profileCleanup ??= host
        .terminateProcesses({ graceMs: 100, killWaitMs: 1000 })
        .catch(() => undefined);
      return profileCleanup;
    };
    const onRevocation = () => {
      detachCredentialObservers();
      void stopProfile();
    };
    const detachCredentialObservers = () => {
      revocation?.removeEventListener("abort", onRevocation);
      attemptSignal.removeEventListener("abort", detachCredentialObservers);
    };
    revocation?.addEventListener("abort", onRevocation, {
      once: true,
    });
    // Canonical settlement can retire the attachment without calling dispose.
    // Once the owner aborts the attempt, it takes over original host cleanup.
    attemptSignal.addEventListener("abort", detachCredentialObservers, {
      once: true,
    });
    if (attemptSignal.aborted) detachCredentialObservers();
    let owner: OpenCodeServerOwner;
    try {
      owner = await OpenCodeServerOwner.start({
        host,
        executable: this.options.executable,
        signal,
      });
    } catch (error) {
      detachCredentialObservers();
      if (revocation?.aborted)
        throw new OpenCodeTransportError("selected credential revoked", true);
      throw error;
    }
    let mapper: OpenCodeEventMapper | undefined;
    let native: OpenCodeSession | undefined;
    let steering = Promise.resolve();
    let executing = false;
    let execution: Promise<void> | undefined;
    let quiescenceJob: Promise<HarnessQuiescence> | undefined;
    let stopping = false;
    let shutdown: Promise<boolean> | undefined;
    let provenQuiescence: HarnessQuiescence | undefined;
    let observationIntegrityLost = false;
    let observationIntegritySealed = false;
    let pendingObservations = 0;
    const deliver = async (observation: Parameters<typeof observe>[0]) => {
      pendingObservations++;
      try {
        return await observe(observation);
      } catch {
        observationIntegrityLost = true;
        observationIntegritySealed = false;
        provenQuiescence = undefined;
        throw new OpenCodeTransportError("observation commit ambiguous", true);
      } finally {
        pendingObservations--;
      }
    };
    let resolveForeground!: () => void;
    let rejectForeground!: (error: Error) => void;
    const foreground = new Promise<void>((resolve, reject) => {
      resolveForeground = resolve;
      rejectForeground = reject;
    });
    void foreground.catch(() => undefined);
    const fencePolicy = () => {
      stopping = true;
      native?.fence();
      void stopProfile();
      const error = new OpenCodeTransportError(
        "effective profile or selected credential unavailable",
        true,
      );
      rejectForeground(error);
      return error;
    };
    const assertOpening = () => {
      signal.throwIfAborted();
      if (stopping)
        throw new OpenCodeTransportError("native profile stopped", true);
    };
    try {
      const { nativePid } = owner;
      native = await OpenCodeSession.create(
        owner.transport,
        {
          model,
          permissions: nativePermissions,
          agent: configuration.agent,
          location: { directory: host.workspaceRoot },
        },
        async (event, withdrawal, applied = []) => {
          if (observationIntegritySealed) {
            observationIntegrityLost = true;
            provenQuiescence = undefined;
            throw new OpenCodeTransportError(
              "observation after integrity barrier",
              true,
            );
          }
          if (!mapper || !native || !executing)
            throw new OpenCodeTransportError("work before execute", true);
          for (const payload of [
            ...mapper.map(event, withdrawal),
            ...applied,
          ]) {
            // HarnessSessionManager owns journal-before-send and validates the exact commit ACK.
            await deliver({
              session,
              externalTurnId: native.externalTurnId,
              payload,
            });
          }
          if (mapper.foregroundEnded) resolveForeground();
        },
        {
          observe: (event) => {
            try {
              payer.observe(event);
            } catch {
              throw fencePolicy();
            }
          },
          beforeCreate: async () => {
            // Recheck the actual running profile before revealing a provider key.
            await assertNativeProfile(nativePid, null);
            if (payer instanceof OpenCodePublicFree) {
              await payer.verify(owner.transport, signal);
              return assertOpening;
            }
            await payer.establish(owner.transport, signal, assertOpening);
            const authorize = await payer.authorize(signal);
            return () => {
              assertOpening();
              authorize();
            };
          },
        },
        restored,
      );
      const session = HarnessSessionSchema.parse({
        runAttemptId: command.selection.runAttemptId,
        instanceId: command.selection.instanceId,
        externalSessionId: native.id,
        processGeneration: host.processGeneration,
      });
      mapper = new OpenCodeEventMapper({
        selection: command.selection,
        session,
        model,
        permissions: nativePermissions,
        priorThreadTokens: configuration.priorThreadTokens,
        importedUsage: restored?.info,
      });
      const capturedNative = native;
      const assertDispatchOpen = () => {
        if (stopping)
          throw new OpenCodeTransportError("dispatch fenced by Stop", false);
      };
      const assertPolicy = async (effectSignal: AbortSignal = signal) => {
        assertDispatchOpen();
        const dispatchSignal = AbortSignal.any([signal, effectSignal]);
        try {
          await capturedNative.assertPermissions(nativePermissions);
          await assertNativeProfile(nativePid, capturedNative.id);
          await payer.verify(owner.transport, dispatchSignal);
          const authorize =
            payer instanceof OpenCodeSelectedApiKey
              ? await payer.authorize(dispatchSignal)
              : () => dispatchSignal.throwIfAborted();
          return () => {
            assertDispatchOpen();
            try {
              authorize();
            } catch {
              throw fencePolicy();
            }
          };
        } catch {
          assertDispatchOpen();
          throw fencePolicy();
        }
      };

      if (reviews) {
        const tools = reviewTools(reviews, capturedNative.id, async () => {
          const authorize = await assertPolicy();
          return () => {
            if (!executing || host.mutationsFenced || !mapper || mapper.foregroundEnded ||
                owner.transport.continuity !== "ready")
              throw new OpenCodeTransportError("review outside active session", true);
            authorize();
          };
        });
        await owner.transport.attachTools(reviewServer, host.workspaceRoot, tools, signal);
      }
      const capturedMapper = mapper;
      const fingerprint = JSON.stringify(command);
      void owner.process.exited.then((exit) => {
        if (
          !owner.process.stdin.writableEnded ||
          exit.kind !== "exited" ||
          exit.code !== 0 ||
          exit.signal !== null ||
          !observationIntegritySealed ||
          owner.transport.observationIntegrityLost
        )
          observationIntegrityLost = true;
        rejectForeground(new OpenCodeTransportError("process exited", true));
      });
      void owner.transport.disconnected.then((reason) => {
        if (
          reason !== "closed" ||
          !observationIntegritySealed ||
          owner.transport.observationIntegrityLost
        )
          observationIntegrityLost = true;
        rejectForeground(new OpenCodeTransportError("stream continuity", true));
      });
      const abort = () => {
        stopping = true;
        capturedNative.fence();
        host.fence();
        rejectForeground(new OpenCodeTransportError("attempt aborted", true));
      };
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort, { once: true });
      let checkpoint: ReturnType<typeof verifiedTransfer> | undefined;
      const checkQuiescence: HarnessLiveSession["awaitQuiescence"] = async ({
        timeoutMs,
      }) => {
        if (
          observationIntegrityLost ||
          owner.transport.observationIntegrityLost
        )
          return {
            status: "unknown",
            session,
            reason: "observation_integrity_lost",
          };
        if (
          provenQuiescence?.status === "quiescent" &&
          provenQuiescence.observationIntegrity === "complete"
        )
          return provenQuiescence;
        const interrupted = stopping;
        if (!shutdown) {
          const revision = owner.transport.observationBarrierRevision();
          if (
            revision === undefined ||
            (!interrupted && !capturedMapper.foregroundEnded) ||
            pendingObservations > 0 ||
            !(await capturedNative.drained())
          )
            return { status: "unknown", session, reason: "work_still_running" };
          const transfer = continuation && !interrupted && capturedMapper.foregroundSucceeded
            ? await exportSession(owner.transport, session.externalSessionId)
            : undefined;
          if (
            stopping !== interrupted ||
            pendingObservations > 0 ||
            capturedNative.pendingNativeWork > 0 ||
            observationIntegrityLost ||
            !owner.transport.sealObservationStream(revision)
          )
            return { status: "unknown", session, reason: "work_still_running" };

          // No await between sealing the verified revision and fencing dispatch.
          // A retry joins this shutdown without reopening the stream or sending EOF twice.
          observationIntegritySealed = true;
          host.fence();
          capturedNative.fence();
          checkpoint = transfer;
          shutdown = owner.shutdownAfterSeal();
        }
        const timer = new AbortController();
        let closed: boolean | undefined;
        try {
          closed = await Promise.race([
            shutdown,
            delay(timeoutMs, undefined, { signal: timer.signal }),
          ]);
        } finally {
          timer.abort();
        }
        if (closed === undefined)
          return { status: "unknown", session, reason: "work_still_running" };
        if (
          !closed ||
          observationIntegrityLost ||
          owner.transport.observationIntegrityLost
        ) {
          observationIntegrityLost = true;
          return {
            status: "unknown",
            session,
            reason: "observation_integrity_lost",
          };
        }
        if (stopping !== interrupted)
          return { status: "unknown", session, reason: "work_still_running" };
        // Process closure alone cannot attest the host's full execution scope.
        const evidence = HarnessQuiescenceSchema.parse(
          await this.options.proveQuiescence({
            host,
            session,
            timeoutMs,
            interrupted,
          }),
        );
        if (!sameSession(session, evidence.session))
          throw new OpenCodeTransportError("quiescence binding", true);
        if (
          evidence.status === "quiescent" &&
          (evidence.observationIntegrity !== "complete" ||
            observationIntegrityLost ||
            owner.transport.observationIntegrityLost ||
            owner.transport.continuity !== "closed")
        ) {
          observationIntegrityLost = true;
          return {
            status: "unknown",
            session,
            reason: "observation_integrity_lost",
          };
        }
        if (
          evidence.status === "quiescent" &&
          (stopping !== interrupted ||
            pendingObservations > 0 ||
            capturedNative.pendingNativeWork > 0)
        )
          return { status: "unknown", session, reason: "work_still_running" };
        if (evidence.status === "quiescent") {
          try {
            if (continuation && checkpoint && !interrupted) {
              await continuation.save(binding(session), verifiedTransfer(checkpoint,
                session.externalSessionId, host.workspaceRoot, model, nativePermissions, capturedNative.externalTurnId));
              checkpoint = undefined;
            }
            if (capturedMapper.foregroundEnded) {
              await deliver({
                session,
                externalTurnId: capturedNative.externalTurnId,
                payload: capturedMapper.terminalAfterQuiescence(evidence),
              });
            }
            await deliver({
              session,
              externalTurnId: capturedNative.externalTurnId,
              payload: { kind: "quiescence", evidence },
            });
            if (
              observationIntegrityLost ||
              owner.transport.observationIntegrityLost
            )
              throw new OpenCodeTransportError(
                "observation integrity barrier failed",
                true,
              );
            provenQuiescence = evidence;
          } catch {
            observationIntegrityLost = true;
            observationIntegritySealed = false;
            provenQuiescence = undefined;
            return {
              status: "unknown",
              session,
              reason: "observation_integrity_lost",
            };
          }
        }
        return evidence;
      };
      const live: HarnessLiveSession = {
        session,
        execute: async (request) => {
          if (
            executing ||
            stopping ||
            request.signal.aborted ||
            JSON.stringify(HarnessStartCommandSchema.parse(request.command)) !==
              fingerprint
          ) {
            throw new OpenCodeTransportError(
              "execute binding or duplicate",
              true,
            );
          }
          executing = true;
          execution = (async () => {
            request.signal.throwIfAborted();
            const authorizeDispatch = await assertPolicy(request.signal);
            await capturedNative.prompt(command.prompt, authorizeDispatch);
            await foreground;
            while (!stopping) {
              const evidence = await live.awaitQuiescence({ timeoutMs: 2000 });
              if (evidence.status === "quiescent") return;
              if (evidence.reason !== "work_still_running")
                throw new OpenCodeTransportError(
                  "quiescence unavailable",
                  true,
                );
              await delay(500, undefined, { signal: request.signal });
            }
            throw new OpenCodeTransportError("attempt stopped", true);
          })();
          void execution.catch(() => undefined);
          return execution;
        },
        observeExisting: ({ signal: observerSignal }) => {
          if (observerSignal.aborted || !execution)
            return Promise.reject(
              new OpenCodeTransportError("no live execution to observe", true),
            );
          // Only the existing provider execution is observed. No prompt/steer/reply is sent.
          return execution;
        },
        control: async (raw) => {
          const control = HarnessControlCommandSchema.parse(raw);
          const origin =
            control.kind === "reply" || control.kind === "user_input_reply"
              ? control.reply.replyTo.session
              : control.session;
          if (!sameSession(session, origin))
            throw new OpenCodeTransportError("control binding", true);
          if (control.kind === "steer") {
            // Keep canonical order without delaying Stop behind policy checks.
            const dispatch = steering.then(async () => {
              if (
                !executing ||
                capturedMapper.foregroundEnded ||
                control.expectedExternalTurnId !== capturedNative.externalTurnId
              )
                throw new OpenCodeTransportError("steering binding", false);
              const authorize = await assertPolicy();
              await capturedNative.steer(control, authorize);
            });
            steering = dispatch.catch(() => undefined);
            await dispatch;
            return { accepted: true };
          }
          if (control.kind === "user_input_reply") {
            const reply = control.reply;
            const form = capturedNative.pendingForm(reply.replyTo.requestId);
            if (
              stopping ||
              !form ||
              form.sessionID !== reply.replyTo.origin ||
              reply.replyTo.authOwnerGeneration !==
                command.selection.authOwnerGeneration
            ) {
              throw new OpenCodeTransportError("question origin", true);
            }
            const authorizeDispatch = await assertPolicy();
            await capturedNative.replyForm(
              form.id,
              questionAnswer(form, reply.response),
              authorizeDispatch,
            );
            return { accepted: true };
          }
          if (control.kind === "reply") {
            const reply = control.reply;
            if (
              publicFree ||
              stopping ||
              reply.grantScope ||
              reply.replyTo.authOwnerGeneration !==
                command.selection.authOwnerGeneration ||
              capturedNative.permissionOrigin(reply.replyTo.requestId) !==
                reply.replyTo.origin
            ) {
              throw new OpenCodeTransportError("permission origin", true);
            }
            const authorizeDispatch = await assertPolicy();
            await capturedNative.replyPermission(
              reply.replyTo.requestId,
              reply.decision === "approved" ? "once" : "reject",
              authorizeDispatch,
            );
            return { accepted: true };
          }
          stopping = true;
          capturedNative.fence();
          host.fence();
          if (control.kind === "interrupt") {
            await capturedNative.interrupt(attemptSignal);
            return { accepted: true };
          }
          try {
            await host.terminateProcesses({ graceMs: 1000, killWaitMs: 1000 });
            await owner.transport.close();
          } finally {
            signal.removeEventListener("abort", abort);
            detachCredentialObservers();
          }
          return { accepted: true };
        },
        awaitQuiescence: (request) => {
          if (
            !Number.isSafeInteger(request.timeoutMs) ||
            request.timeoutMs < 0 ||
            request.timeoutMs > 60_000
          )
            return Promise.reject(
              new OpenCodeTransportError("quiescence deadline", false),
            );
          if (
            observationIntegrityLost ||
            owner.transport.observationIntegrityLost
          )
            return Promise.resolve({
              status: "unknown",
              session,
              reason: "observation_integrity_lost",
            });
          if (
            provenQuiescence?.status === "quiescent" &&
            provenQuiescence.observationIntegrity === "complete"
          )
            return Promise.resolve(provenQuiescence);
          if (!quiescenceJob) {
            quiescenceJob = checkQuiescence(request);
            void quiescenceJob
              .finally(() => {
                quiescenceJob = undefined;
              })
              .catch(() => undefined);
          }
          return quiescenceJob;
        },
      };
      return live;
    } catch {
      try {
        await stopProfile();
        await owner.transport.close();
      } finally {
        detachCredentialObservers();
      }
      throw new OpenCodeTransportError("session initialization", true);
    }
  }
}

function sameSession(a: HarnessSession, b: HarnessSession): boolean {
  return (
    a.runAttemptId === b.runAttemptId &&
    a.instanceId === b.instanceId &&
    a.externalSessionId === b.externalSessionId &&
    a.processGeneration === b.processGeneration
  );
}
