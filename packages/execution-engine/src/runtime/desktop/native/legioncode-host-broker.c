/* Privileged Native command resource service and its unprivileged XPC bridge.
 * Build only; packaging/setup owns installation, approval and launchd. Never
 * setid this binary. Missing setup, writer ABI or qualification fails closed. */
#include "legioncode-host-descriptor.h"
#include "legioncode-host-recovery.h"
#include "legioncode-host-worktree-access.h"
#include "legioncode-host-retirement.h"
#include "legioncode-host-setup-auth.h"
#include "legioncode-host-qualification.h"
#include "legioncode-host-worktree-join.h"
#include <stdatomic.h>

static lc_host_approval approval;
static lc_host_scope scopes[LC_HOST_MAX_SCOPES];
static xpc_connection_t owners[LC_HOST_MAX_SCOPES];
static lc_host_reauthorization reauthorization;
static bool reauthorization_originals_closed(void);
static int state_directory = -1;
static lc_host_qualification qualification;
static lc_host_worktree_pending worktree_waiters[LC_HOST_WORKTREE_PENDING];

static const char *phase_name(lc_host_scope *scope) {
  if (scope->record.phase == LC_HOST_UNKNOWN) return "unknown";
  if (scope->record.phase == LC_HOST_CLOSED) return "closed";
  if (scope->record.phase == LC_HOST_CLOSING) return "closing";
  if (scope->record.phase == LC_HOST_RUNNING) return "running";
  if (scope->record.phase == LC_HOST_PREPARED) return "prepared";
  return scope->child && scope->reaped ? "commandComplete" : "idle";
}
/* One optional field per overflowing stream keeps the frame within the
 * 32-field limit. Header is the total byte count in network order. */
static void command_tail(xpc_object_t reply, const char *key, const unsigned char *data, size_t size, uint64_t total) {
  if (size <= 32768) return;
  unsigned char packet[8 + LC_HOST_OUTPUT_TAIL];
  lc_host_write32(packet, (uint32_t)(total >> 32));
  lc_host_write32(packet + 4, (uint32_t)total);
  memcpy(packet + 8, data + size - LC_HOST_OUTPUT_TAIL, LC_HOST_OUTPUT_TAIL);
  xpc_dictionary_set_data(reply, key, packet, sizeof(packet));
}
static xpc_object_t scope_reply(lc_host_scope *scope) {
  xpc_object_t reply = lc_host_reply(phase_name(scope), "okay");
  lc_host_put(reply, "generation", approval.generation); lc_host_put(reply, "policy", approval.policy);
  lc_host_put(reply, "policyGeneration", approval.policy_generation);
  lc_host_put(reply, "capability", scope->capability);
  char digest[65]; lc_host_hex(scope->record.binding.scope_sha256, 32, digest, sizeof(digest)); lc_host_put(reply, "scopeSHA256", digest);
  lc_host_put_number(reply, "rootDevice", scope->record.binding.root.device); lc_host_put_number(reply, "rootInode", scope->record.binding.root.inode);
  lc_host_put_number(reply, "namespaceDevice", scope->record.binding.namespace.device); lc_host_put_number(reply, "namespaceInode", scope->record.binding.namespace.inode);
  lc_host_put_number(reply, "fenceDevice", scope->record.binding.fence.device); lc_host_put_number(reply, "fenceInode", scope->record.binding.fence.inode);
  lc_host_hex(scope->record.binding.resource_id, 32, digest, sizeof(digest)); lc_host_put(reply, "resourceId", digest);
  lc_host_hex(scope->record.binding.broker_resource_generation, 32, digest, sizeof(digest)); lc_host_put(reply, "resourceGeneration", digest);
  lc_host_hex(scope->record.metadata.digest, 32, digest, sizeof(digest)); lc_host_put(reply, "metadataSHA256", digest);
  lc_host_put_number(reply, "slotGeneration", scope->record.uid_slot_generation);
  lc_host_hex(scope->record.cleanup_receipt, 32, digest, sizeof(digest)); lc_host_put(reply, "cleanupReceipt", digest);
  lc_host_hex(scope->record.retirement_nonce, 32, digest, sizeof(digest)); lc_host_put(reply, "retirementNonce", digest);
  lc_host_put(reply, "commandId", scope->command_id); lc_host_put(reply, "commandDigest", scope->command_digest);
  lc_host_put(reply, "quiescent", scope->released ? "true" : "false");
  lc_host_put(reply, "commandClosed", scope->record.phase == LC_HOST_IDLE && scope->child && scope->reaped ? "true" : "false");
  lc_host_put(reply, "timedOut", scope->timed_out ? "true" : "false");
  lc_host_put(reply, "truncated", scope->truncated || scope->stdout_size > 32768 || scope->stderr_size > 32768 ? "true" : "false");
  lc_host_put_number(reply, "exitCode", scope->reaped && WIFEXITED(scope->wait_status) ? (uint64_t)WEXITSTATUS(scope->wait_status) : 256);
  lc_host_put_number(reply, "signal", scope->reaped && WIFSIGNALED(scope->wait_status) ? (uint64_t)WTERMSIG(scope->wait_status) : 0);
  if (scope->bootstrap.mode > LC_HOST_CODEX_PROBE) {
    lc_host_put_number(reply, "nativePid", scope->codex_pid);
    if (scope->released && scope->reaped && scope->codex_pid > 1)
      lc_host_put(reply, "groupAbsent", kill(-scope->codex_pid, 0) < 0 && errno == ESRCH ? "true" : "false");
    lc_host_put(reply, "truncated", scope->truncated ? "true" : "false");
    return reply;
  }
  if (scope->bootstrap.mode == LC_HOST_CODEX_PROBE) {
    lc_host_put(reply, "codexHome", scope->record.work_path);
    lc_host_put(reply, "codexNaturalEOF", scope->record.phase == LC_HOST_IDLE && scope->reaped &&
      scope->stdout_closed && scope->stderr_closed && !scope->codex_probe_forced ? "true" : "false");
  }
  xpc_dictionary_set_data(reply, "stdout", scope->stdout_bytes, scope->stdout_size > 32768 ? 32768 : scope->stdout_size);
  xpc_dictionary_set_data(reply, "stderr", scope->stderr_bytes, scope->stderr_size > 32768 ? 32768 : scope->stderr_size);
  return reply;
}
/* Prepare rejections reserve two fields for the requested identity. Only
 * deliver tails when observing the original command via scopeStatus. */
static xpc_object_t command_status(lc_host_scope *scope) {
  xpc_object_t reply = scope_reply(scope);
  if (!scope->bootstrap.mode && scope->stdout_closed && scope->stderr_closed && scope->reaped) {
    command_tail(reply, "stdoutTail", scope->stdout_bytes, scope->stdout_size, scope->stdout_total);
    command_tail(reply, "stderrTail", scope->stderr_bytes, scope->stderr_size, scope->stderr_total);
  }
  return reply;
}
static void codex_take(xpc_object_t reply, const char *key, unsigned char *bytes, size_t *size) {
  size_t n = *size > 32768 ? 32768 : *size;
  xpc_dictionary_set_data(reply, key, bytes, n);
  *size -= n;
  memmove(bytes, bytes + n, *size);
  memset(bytes + *size, 0, n);
}

/* Serialized on the original peer. A lost reply is never replayable. */
static xpc_object_t codex_exchange(lc_host_scope *scope, xpc_object_t request, const char *operation) {
  static const char *const fields[] = { "version", "operation", "generation", "capability", "commandId", "commandDigest", "input" };
  char id[257], digest[65];
  bool sending = !strcmp(operation, "writeCodex");
  if (!lc_host_fields(request, fields, sending ? 7 : 6) ||
      !lc_host_get(request, "commandId", id, sizeof(id)) || strcmp(id, scope->command_id) ||
      !lc_host_get(request, "commandDigest", digest, sizeof(digest)) || strcmp(digest, scope->command_digest))
    return lc_host_reply("unavailable", "commandIdentityConflict");
  lc_host_scope_tick(state_directory, scope);
  if (!strcmp(operation, "readCodex")) {
    xpc_object_t reply = scope_reply(scope);
    codex_take(reply, "stdout", scope->stdout_bytes, &scope->stdout_size);
    codex_take(reply, "stderr", scope->stderr_bytes, &scope->stderr_size);
    bool terminal = scope->record.phase == LC_HOST_IDLE || scope->record.phase == LC_HOST_CLOSED;
    lc_host_put(reply, "commandClosed", terminal && scope->reaped && scope->stdout_closed && scope->stderr_closed &&
      !scope->stdout_size && !scope->stderr_size ? "true" : "false");
    return reply;
  }
  if (scope->record.phase != LC_HOST_RUNNING || scope->sealed || !scope->codex_pid || scope->reaped ||
      scope->codex_input_fd < 0 || !lc_host_scope_current(scope) || !lc_host_scope_path_current(scope) ||
      !lc_host_reservation_current(state_directory, &approval, &scope->record.binding, scope->record.uid_slot_generation))
    return lc_host_reply("unavailable", "codexInputUnavailable");
  if (sending) {
    size_t length = 0;
    const void *data = xpc_dictionary_get_data(request, "input", &length);
    if (!data || !length || length > 32768) return lc_host_reply("unavailable", "invalidRequest");
    ssize_t n = write(scope->codex_input_fd, data, length);
    if (n < 0 && (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK)) n = 0;
    if (n < 0) return lc_host_reply("unavailable", "codexWriteFailed");
    xpc_object_t reply = scope_reply(scope);
    lc_host_put_number(reply, "accepted", (uint64_t)n);
    return reply;
  }
  if (!lc_host_launch_close(&scope->codex_input_fd)) {
    lc_host_scope_unknown(state_directory, scope);
    return lc_host_reply("unknown", "codexInputClosureUnconfirmed");
  }
  return scope_reply(scope);
}

static xpc_object_t serve_request(xpc_connection_t peer, xpc_object_t request, const lc_host_record_scan *history) {
  char operation[40], version[8], generation[65];
  if (lc_host_get(request, "operation", operation, sizeof(operation)) && !strcmp(operation, "installedDescriptor"))
    return lc_host_descriptor_reply(&approval, peer, request);
  if (!lc_host_authorize(&approval, peer, request) || !lc_host_get(request, "version", version, sizeof(version)) ||
      strcmp(version, "1") || !lc_host_get(request, "operation", operation, sizeof(operation))) return lc_host_reply("unavailable", "unauthorized");
  if (!strcmp(operation, "status")) {
    static const char *const fields[] = { "version", "operation" };
    if (!lc_host_fields(request, fields, 2)) return lc_host_reply("unavailable", "invalidRequest");
    bool ready = approval.qualified && !approval.reauthorization_sealed && lc_host_writer_supported();
    xpc_object_t reply = lc_host_reply(ready ? "ready" : "unavailable", approval.reauthorization_sealed ? "reauthorizationSealed" : !approval.qualified ? "qualificationRequired" :
      !lc_host_writer_supported() ? "writerABIUnavailable" : "okay");
    lc_host_put(reply, "generation", approval.generation); lc_host_put(reply, "policy", approval.policy);
    lc_host_put(reply, "policyGeneration", approval.policy_generation);
    lc_host_put(reply, "codexStdio", ready && approval.codex_qualified ? "true" : "false");
    lc_host_put(reply, "codexProbe", ready && approval.codex_qualified ? "true" : "false"); return reply;
  }
  if (!strcmp(operation, "setupReauthorizationSeal"))
    return lc_host_reauthorization_request(state_directory, &approval, request, &reauthorization, &qualification, scopes);
  if (!strcmp(operation, "setupQualificationDescribe") || !strcmp(operation, "setupQualificationStart") ||
      !strcmp(operation, "setupQualificationStatus") || !strcmp(operation, "setupQualificationCancel") ||
      !strcmp(operation, "setupQualificationBridgeClosed") || !strcmp(operation, "setupQualificationCodexEOF"))
    return lc_host_setup_request(state_directory, &approval, request, operation, &qualification, scopes, owners, peer);
  lc_host_launch_mode mode = LC_HOST_SHELL;
  if (!strcmp(operation, "prepareCodexProbe")) mode = LC_HOST_CODEX_PROBE;
  if (!strcmp(operation, "prepareCodexApiRead")) mode = LC_HOST_CODEX_API_READ;
  if (!strcmp(operation, "prepareCodexApiWrite")) mode = LC_HOST_CODEX_API_WRITE;
  if (!strcmp(operation, "prepareCodexAccountRead")) mode = LC_HOST_CODEX_ACCOUNT_READ;
  if (!strcmp(operation, "prepareCodexAccountWrite")) mode = LC_HOST_CODEX_ACCOUNT_WRITE;
  if (approval.reauthorization_sealed && (!strcmp(operation, "prepareScope") || !strcmp(operation, "prepareCommand") || !strcmp(operation, "releaseCommand") ||
      !strcmp(operation, "observeWorktreeWriters") || mode != LC_HOST_SHELL || !strcmp(operation, "releaseCodex") || !strcmp(operation, "writeCodex") || !strcmp(operation, "releaseCodexProbe")))
    return lc_host_reply("unavailable", "reauthorizationSealed");
  if (!approval.qualified || !lc_host_writer_supported() ||
      !lc_host_get(request, "generation", generation, sizeof(generation)) || strcmp(generation, approval.generation)) return lc_host_reply("unavailable", "serviceGenerationChanged");
  if (!strcmp(operation, "observeWorktreeWriters")) return NULL;
  if (!strcmp(operation, "recoveryDescribe") || !strcmp(operation, "recoverySeal")) {
    if (!history) return NULL;
    return lc_host_recovery(state_directory, &approval, request, scopes, !strcmp(operation, "recoverySeal"), history);
  }
  if (!strcmp(operation, "prepareScope")) {
    if (!history) return NULL;
    for (size_t i = 0; i < LC_HOST_MAX_SCOPES; i++) {
      if (scopes[i].used) continue;
      if (!lc_host_scope_open(state_directory, &approval, request, &scopes[i], history)) return lc_host_reply("unknown", "scopePreparationUnconfirmed");
      owners[i] = peer; xpc_retain(peer);
      xpc_object_t reply = scope_reply(&scopes[i]);
      if (approval.codex_qualified) lc_host_put(reply, "codexHome", scopes[i].record.work_path);
      return reply;
    }
    return lc_host_reply("unavailable", "resourceLimit");
  }
  char capability[65];
  if (!lc_host_get(request, "capability", capability, sizeof(capability)) || strlen(capability) != 64) return lc_host_reply("unavailable", "invalidRequest");
  lc_host_scope *scope = NULL;
  for (size_t i = 0; i < LC_HOST_MAX_SCOPES; i++) if (scopes[i].used && !strcmp(scopes[i].capability, capability)) { scope = &scopes[i]; break; }
  if (!scope && !strcmp(operation, "confirmResourceRetirement")) {
    /* Repeated confirmation after a lost ACK is read-only historical lookup.
     * It never examines the current occupant of this resource's former UID. */
    unsigned char raw[32], hash[32]; char name[80], hex[65]; lc_host_scope_record record;
    if (!lc_host_unhex(capability, raw, 32)) return lc_host_reply("unavailable", "invalidRequest");
    CC_SHA256(raw, 32, hash); lc_host_hex(hash, 32, hex, sizeof(hex)); snprintf(name, sizeof(name), "resource.%s", hex);
    if (!lc_host_record_read(state_directory, name, &record) || record.purpose != LC_HOST_RESOURCE_NATIVE ||
        record.binding.actor_uid != approval.actor || strcmp(record.origin_generation, approval.generation) ||
        !record.retirement_confirmed || !lc_host_retirement_matches(&record, request)) return lc_host_reply("unknown", "retirementUnconfirmed");
    return lc_host_reply("retired", "okay");
  }
  if (!scope) return lc_host_reply("unknown", "resourceRecoveryRequired");
  if (scope->record.purpose != LC_HOST_RESOURCE_NATIVE) return lc_host_reply("unavailable", "resourcePurposeConflict");
  if (!strcmp(operation, "retireScope")) {
    static const char *const fields[] = { "version", "operation", "generation", "capability" };
    if (!lc_host_fields(request, fields, 4) || !lc_host_retirement_begin(state_directory, scope))
      return lc_host_reply("unknown", "retirementUnconfirmed");
    /* Retain the original owner/projection and UID slot. This ACK only gives
     * the host a one-shot nonce; it is NOT final physical-writer retirement. */
    return scope_reply(scope);
  }
  if (!strcmp(operation, "confirmResourceRetirement")) {
    if (!lc_host_retirement_matches(&scope->record, request)) return lc_host_reply("unknown", "retirementIdentityConflict");
    if (!scope->owner_disconnected) return lc_host_reply("retirementPending", "okay");
    if (!lc_host_retirement_finish(state_directory, &approval, scope, request)) return lc_host_reply("unknown", "retirementUnconfirmed");
    for (size_t i = 0; i < LC_HOST_MAX_SCOPES; i++) if (&scopes[i] == scope) {
      scope->used = false; if (owners[i]) xpc_release(owners[i]); owners[i] = NULL; break;
    }
    return lc_host_reply("retired", "okay");
  }
  bool interactive = scope->bootstrap.mode > LC_HOST_CODEX_PROBE;
  if (interactive && owners[scope - scopes] != peer) return lc_host_reply("unavailable", "resourceOwnerConflict");
  if (interactive && (!strcmp(operation, "readCodex") || !strcmp(operation, "writeCodex") || !strcmp(operation, "endCodex")))
    return codex_exchange(scope, request, operation);
  if (!strcmp(operation, "prepareCommand") || mode != LC_HOST_SHELL) {
    if (mode != LC_HOST_SHELL && owners[scope - scopes] != peer) return lc_host_reply("unavailable", "resourceOwnerConflict");
    lc_host_requested_command requested;
    lc_host_command_preparation prepared = mode != LC_HOST_SHELL
      ? lc_host_prepare_command_internal(state_directory, &approval, scope, request, LC_HOST_RESOURCE_NATIVE, scopes, &requested, mode)
      : lc_host_prepare_command(state_directory, &approval, scope, request, scopes, &requested);
    if (prepared == LC_HOST_COMMAND_REJECTED) return lc_host_reply("unknown", "commandPreparationRejected");
    xpc_object_t reply = scope_reply(scope);
    if (prepared == LC_HOST_COMMAND_BUSY) {
      lc_host_put(reply, "state", "busy"); lc_host_put(reply, "code", "actorAccessEpochBusy");
      lc_host_put(reply, "requestedCommandId", requested.id); lc_host_put(reply, "requestedCommandDigest", requested.digest);
    }
    return reply;
  }
  if (!strcmp(operation, "releaseCodex") || !strcmp(operation, "releaseCommand") || !strcmp(operation, "releaseCodexProbe") ||
      !strcmp(operation, "closeCodexProbeInput")) {
    bool codex_probe = strcmp(operation, "releaseCommand") != 0;
    if (interactive != (!strcmp(operation, "releaseCodex")) || codex_probe != (scope->bootstrap.mode != 0) ||
        (codex_probe && owners[scope - scopes] != peer)) return lc_host_reply("unavailable", "resourceOwnerConflict");
    static const char *const fields[] = { "version", "operation", "generation", "capability", "commandId", "commandDigest" };
    char id[257], digest[65];
    if (!lc_host_fields(request, fields, 6) || !lc_host_get(request, "commandId", id, sizeof(id)) ||
        !lc_host_get(request, "commandDigest", digest, sizeof(digest)) || strcmp(id, scope->command_id) || strcmp(digest, scope->command_digest)) return lc_host_reply("unavailable", "commandIdentityConflict");
    if (!strcmp(operation, "closeCodexProbeInput")) {
      if (scope->record.phase != LC_HOST_RUNNING || scope->codex_input_fd < 0)
        return lc_host_reply("unavailable", "codexInputUnavailable");
      if (!lc_host_launch_close(&scope->codex_input_fd)) {
        lc_host_scope_unknown(state_directory, scope);
        return lc_host_reply("unknown", "codexInputClosureUnconfirmed");
      }
      return scope_reply(scope);
    }
    /* A matching repeated release observes the original; it never forks twice. */
    if (scope->record.phase == LC_HOST_PREPARED && !lc_host_release_command(state_directory, &approval, scope)) return lc_host_reply("unknown", "commandStartUnconfirmed");
    return scope_reply(scope);
  }
  if (!strcmp(operation, "scopeStatus") || !strcmp(operation, "seal")) {
    if (scope->bootstrap.mode && owners[scope - scopes] != peer)
      return lc_host_reply("unavailable", "resourceOwnerConflict");
    static const char *const fields[] = { "version", "operation", "generation", "capability" };
    if (!lc_host_fields(request, fields, 4)) return lc_host_reply("unavailable", "invalidRequest");
    if (!strcmp(operation, "seal")) (void)lc_host_scope_seal(state_directory, scope);
    lc_host_scope_tick(state_directory, scope);
    return !strcmp(operation, "scopeStatus") ? command_status(scope) : scope_reply(scope);
  }
  return lc_host_reply("unavailable", "unknownOperation");
}

/* Pending admission/discovery owns the original XPC request (including original
 * FD rights) and reply envelope. It is not another attempt, writer or registry.
 * No effect is retried/reconstructed; disconnect cancels before provisioning. */
typedef struct {
  bool used;
  xpc_connection_t peer; xpc_object_t request, envelope;
  lc_host_record_scan history;
} lc_host_history_query;
static lc_host_history_query history_queries[LC_HOST_MAX_SCOPES];
static size_t history_cursor;
static bool reauthorization_originals_closed(void) {
  if (qualification.used && (qualification.phase != LC_QUAL_PASSED && qualification.phase != LC_QUAL_CANCELLED)) return false;
  if (qualification.owner_releasable || qualification.original_start) return false;
  for (size_t i = 0; i < LC_HOST_MAX_SCOPES; i++)
    if (scopes[i].used || owners[i] || history_queries[i].used) return false;
  for (size_t i = 0; i < LC_HOST_WORKTREE_PENDING; i++) if (worktree_waiters[i].peer) return false;
  return true;
}
static void send_reply(xpc_connection_t peer, xpc_object_t envelope, xpc_object_t reply) {
  xpc_dictionary_apply(reply, ^bool(const char *key, xpc_object_t value) { xpc_dictionary_set_value(envelope, key, value); return true; });
  xpc_connection_send_message(peer, envelope); xpc_release(envelope); xpc_release(reply);
}
static void worktree_reply_pending(lc_host_worktree_pending *slot, xpc_object_t reply) {
  xpc_connection_t original = slot->peer; xpc_object_t envelope = slot->envelope;
  slot->peer = NULL; slot->envelope = NULL;
  lc_host_worktree_drop(slot);
  send_reply(original, envelope, reply);
  xpc_release(original);
}
static void worktree_join_expire(uint64_t now) {
  for (size_t i = 0; i < LC_HOST_WORKTREE_PENDING; i++) {
    lc_host_worktree_pending *slot = &worktree_waiters[i];
    if (slot->peer && now >= slot->deadline)
      worktree_reply_pending(slot, lc_host_reply("unavailable", "worktreePairExpired"));
  }
}
static void worktree_join_begin(xpc_connection_t peer, xpc_object_t request, xpc_object_t envelope) {
  char nonce[65]; bool source; uint64_t now;
  if (!lc_host_worktree_pair_request(request, &source, nonce) || !lc_host_monotonic(&now)) {
    send_reply(peer, envelope, lc_host_reply("unavailable", "invalidRequest"));
    return;
  }
  worktree_join_expire(now);
  lc_host_worktree_pending *available = NULL;
  for (size_t i = 0; i < LC_HOST_WORKTREE_PENDING; i++) {
    lc_host_worktree_pending *slot = &worktree_waiters[i];
    if (!slot->peer) { if (!available) available = slot; continue; }
    if (slot->peer == peer || (!strcmp(slot->nonce, nonce) && slot->source == source)) {
      send_reply(peer, envelope, lc_host_reply("unavailable", "worktreePairIdentityConflict"));
      return;
    }
    if (strcmp(slot->nonce, nonce)) continue;
    if (!lc_host_authorize(&approval, slot->peer, slot->request) || approval.reauthorization_sealed) {
      worktree_reply_pending(slot, lc_host_reply("unavailable", "unauthorized"));
      send_reply(peer, envelope, lc_host_reply("unavailable", "unauthorized"));
      return;
    }
    xpc_object_t result = lc_host_worktree_pair(&approval, source ? request : slot->request,
      source ? slot->request : request, nonce);
    xpc_retain(result);
    worktree_reply_pending(slot, result);
    send_reply(peer, envelope, result);
    return;
  }
  if (!available) { send_reply(peer, envelope, lc_host_reply("unavailable", "worktreePairLimit")); return; }
  available->peer = peer; xpc_retain(peer);
  available->request = request; xpc_retain(request);
  available->envelope = envelope; available->source = source;
  available->deadline = now + LC_HOST_WORKTREE_WAIT_MS;
  memcpy(available->nonce, nonce, sizeof(available->nonce));
}
static void history_drop(lc_host_history_query *query) {
  (void)lc_host_scan_close(&query->history);
  if (query->request) xpc_release(query->request);
  if (query->envelope) xpc_release(query->envelope);
  if (query->peer) xpc_release(query->peer);
  memset(query, 0, sizeof(*query));
}
static void history_begin(xpc_connection_t peer, xpc_object_t request, xpc_object_t envelope) {
  unsigned char scope[32];
  if (!lc_host_request_scope(request, scope)) { send_reply(peer, envelope, lc_host_reply("unavailable", "invalidRequest")); return; }
  for (size_t i = 0; i < LC_HOST_MAX_SCOPES; i++) {
    lc_host_history_query *query = &history_queries[i]; if (query->used) continue;
    memset(query, 0, sizeof(*query));
    if (!lc_host_scan_begin(state_directory, approval.actor, scope, &query->history)) {
      send_reply(peer, envelope, lc_host_reply("unknown", "protectedResourceRecordInvalid")); return;
    }
    query->used = true; query->peer = peer; query->request = request; query->envelope = envelope;
    xpc_retain(peer); xpc_retain(request); return;
  }
  send_reply(peer, envelope, lc_host_reply("unavailable", "historyQueryLimit"));
}
static void history_tick(void) {
  uint64_t start, now; if (!lc_host_monotonic(&start)) return;
  size_t visited = 0, reads = 0;
  while (visited++ < LC_HOST_MAX_SCOPES * 8U && reads < 8) {
    if (!lc_host_monotonic(&now) || now - start >= 2) return;
    lc_host_history_query *query = &history_queries[history_cursor++ % LC_HOST_MAX_SCOPES];
    if (!query->used) continue;
    lc_host_scan_step(state_directory, &query->history); reads++;
    if (query->history.phase == LC_HOST_SCAN_PENDING) continue;
    xpc_object_t reply = query->history.phase == LC_HOST_SCAN_COMPLETE ?
      serve_request(query->peer, query->request, &query->history) : lc_host_reply("unknown", "protectedResourceRecordInvalid");
    if (!reply) reply = lc_host_reply("unknown", "protectedResourceRecordInvalid");
    xpc_object_t original_envelope = query->envelope; query->envelope = NULL;
    send_reply(query->peer, original_envelope, reply); history_drop(query);
  }
}

static int serve(void) {
  if (getuid() != 0 || geteuid() != 0 || !lc_host_load_approval(&approval)) return 78;
  /* Setup-created roots only. Starting/health checking never installs accounts,
   * creates protected directories, alters grants or allocates an execution UID. */
  state_directory = lc_host_open_protected(LC_HOST_STATE, true);
  int work = lc_host_open_protected(LC_HOST_WORK, true);
  if (state_directory < 0 || work < 0) return 78;
  close(work);
  if (!lc_host_installed_broker_valid(&approval)) return 78;
  signal(SIGPIPE, SIG_IGN);
  dispatch_queue_t queue = dispatch_queue_create("dev.legioncode.native-host.resources", DISPATCH_QUEUE_SERIAL);
  xpc_connection_t listener = xpc_connection_create_mach_service(LC_HOST_SERVICE, queue, XPC_CONNECTION_MACH_SERVICE_LISTENER);
  if (!listener) return 78;
  xpc_connection_set_event_handler(listener, ^(xpc_object_t event) {
    if (xpc_get_type(event) != XPC_TYPE_CONNECTION) return;
    xpc_connection_t peer = event;
    xpc_connection_set_target_queue(peer, queue);
    xpc_connection_set_event_handler(peer, ^(xpc_object_t request) {
      if (xpc_get_type(request) == XPC_TYPE_ERROR) {
        if (qualification.used && owners[qualification.resource_index] == peer) {
          qualification.original_peer_disconnected = true;
          if (qualification.resource) qualification.resource->owner_disconnected = true;
        }
        for (size_t i = 0; i < LC_HOST_MAX_SCOPES; i++)
          if (history_queries[i].used && history_queries[i].peer == peer) history_drop(&history_queries[i]);
        for (size_t i = 0; i < LC_HOST_WORKTREE_PENDING; i++)
          if (worktree_waiters[i].peer == peer) lc_host_worktree_drop(&worktree_waiters[i]);
        for (size_t i = 0; i < LC_HOST_MAX_SCOPES; i++) if (owners[i] == peer && scopes[i].used) {
          scopes[i].owner_disconnected = true;
          if (!scopes[i].released && scopes[i].record.purpose == LC_HOST_RESOURCE_NATIVE)
            (void)lc_host_scope_seal(state_directory, &scopes[i]);
        }
        return;
      }
      if (xpc_get_type(request) != XPC_TYPE_DICTIONARY) { xpc_connection_cancel(peer); return; }
      xpc_object_t reply = serve_request(peer, request, NULL), envelope = xpc_dictionary_create_reply(request);
      if (!envelope) { if (reply) xpc_release(reply); return; }
      if (!reply) {
        char operation[40];
        if (lc_host_get(request, "operation", operation, sizeof(operation)) && !strcmp(operation, "observeWorktreeWriters"))
          worktree_join_begin(peer, request, envelope);
        else history_begin(peer, request, envelope);
        return;
      }
      send_reply(peer, envelope, reply);
    });
    xpc_connection_resume(peer);
  });
  dispatch_source_t timer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, queue);
  if (!timer) return 78;
  dispatch_source_set_timer(timer, DISPATCH_TIME_NOW, 20000000, 1000000);
  dispatch_source_set_event_handler(timer, ^{
    for (size_t i = 0; i < LC_HOST_MAX_SCOPES; i++) lc_host_scope_tick(state_directory, &scopes[i]);
    history_tick();
    uint64_t now; if (lc_host_monotonic(&now)) worktree_join_expire(now);
    lc_host_qualification_tick(state_directory, &approval, &qualification, scopes);
    lc_host_reauthorization_tick(state_directory, &reauthorization, reauthorization_originals_closed());
    if (qualification.owner_releasable) {
      if (owners[qualification.resource_index]) xpc_release(owners[qualification.resource_index]);
      owners[qualification.resource_index] = NULL; qualification.owner_releasable = false;
    }
  });
  dispatch_resume(timer); xpc_connection_resume(listener); dispatch_main();
}

static int bridge(const char *service_requirement) {
  if (getuid() == 0 || geteuid() != getuid() || !service_requirement || !service_requirement[0] || strlen(service_requirement) > 4096) return 64;
  signal(SIGPIPE, SIG_IGN);
  xpc_connection_t connection = xpc_connection_create_mach_service(LC_HOST_SERVICE, NULL, XPC_CONNECTION_MACH_SERVICE_PRIVILEGED);
  if (!connection || xpc_connection_set_peer_code_signing_requirement(connection, service_requirement)) return 78;
  __block atomic_bool broken = false;
  xpc_connection_set_event_handler(connection, ^(xpc_object_t event) { if (xpc_get_type(event) == XPC_TYPE_ERROR) atomic_store(&broken, true); });
  xpc_connection_resume(connection);
  for (;;) {
    unsigned char length[4]; ssize_t first;
    do { first = read(0, length, sizeof(length)); } while (first < 0 && errno == EINTR);
    if (first == 0) break;
    if (first < 0 || (first < 4 && !lc_host_io(0, length + first, 4 - (size_t)first, false))) return 74;
    uint32_t size = lc_host_read32(length);
    if (!size || size > LC_HOST_MAX_FRAME) return 64;
    unsigned char *body = malloc(size); if (!body) return 70;
    bool read = lc_host_io(0, body, size, false); xpc_object_t request = read ? lc_host_decode(body, size) : NULL; free(body);
    if (!request || atomic_load(&broken)) { if (request) xpc_release(request); return 74; }
    char operation[40];
    if (!lc_host_get(request, "operation", operation, sizeof(operation))) { xpc_release(request); return 64; }
    if (!strcmp(operation, "setupQualificationStart")) {
      xpc_object_t namespace = xpc_fd_create(7);
      if (!namespace) { xpc_release(request); return 64; }
      xpc_dictionary_set_value(request, "namespaceFd", namespace); xpc_release(namespace);
    }
    if (!strcmp(operation, "prepareScope")) {
      xpc_object_t root = xpc_fd_create(5), fence = xpc_fd_create(6), namespace = xpc_fd_create(7);
      if (!root || !fence || !namespace) { if(root)xpc_release(root); if(fence)xpc_release(fence); if(namespace)xpc_release(namespace); xpc_release(request); return 64; }
      xpc_dictionary_set_value(request, "rootFd", root); xpc_dictionary_set_value(request, "fenceFd", fence);
      xpc_dictionary_set_value(request, "namespaceFd", namespace); xpc_release(root); xpc_release(fence); xpc_release(namespace);
    }
    if (!strcmp(operation, "observeWorktreeWriters")) {
      char side[8];
      if (!lc_host_get(request, "side", side, sizeof(side)) || (strcmp(side, "source") && strcmp(side, "parent"))) {
        xpc_release(request); return 64;
      }
      static const char *const source[] = { "sourceFd", LC_HOST_WORKTREE_WRITER_RIGHTS };
      static const char *const parent[] = { "parentFd" };
      bool is_source = !strcmp(side, "source");
      size_t count = is_source ? sizeof(source) / sizeof(source[0]) : 1;
      const char *const *rights = is_source ? source : parent;
      for (size_t i = 0; i < count; i++) {
        xpc_object_t original = xpc_fd_create(5 + (int)i);
        if (!original) { xpc_release(request); return 64; }
        xpc_dictionary_set_value(request, rights[i], original);
        xpc_release(original);
      }
    }
    xpc_object_t reply = xpc_connection_send_message_with_reply_sync(connection, request); xpc_release(request);
    if (!reply || xpc_get_type(reply) != XPC_TYPE_DICTIONARY || !lc_host_send_frame(1, reply)) { if(reply)xpc_release(reply); return 74; }
    xpc_release(reply);
  }
  xpc_connection_cancel(connection); xpc_release(connection); return 0;
}

int main(int argc, char **argv) {
  if (argc == 2 && !strcmp(argv[1], "--serve")) return serve();
  if (argc == 2 && !strcmp(argv[1], "--describe-installed")) return lc_host_describe_installed();
  if (argc == 2 && !strcmp(argv[1], "--bootstrap")) return lc_host_bootstrap_target();
  if (argc == 3 && !strcmp(argv[1], "--bridge")) return bridge(argv[2]);
  return 64;
}
