#ifndef LEGIONCODE_HOST_WORKTREE_JOIN_H
#define LEGIONCODE_HOST_WORKTREE_JOIN_H
#include "legioncode-host-worktree-writers.h"

/* These slots owe a reply to an original peer. The original message holds
 * borrowed rights, while the Utility remains the owner of both OFD fences. */
#define LC_HOST_WORKTREE_PENDING 8U
#define LC_HOST_WORKTREE_WAIT_MS 3000U
typedef struct {
  xpc_connection_t peer;
  xpc_object_t request, envelope;
  char nonce[65];
  bool source;
  uint64_t deadline;
} lc_host_worktree_pending;

static inline bool lc_host_worktree_pair_request(xpc_object_t request, bool *source, char nonce[65]) {
  char side[8]; unsigned char key[32];
  if (!lc_host_get(request, "side", side, sizeof(side)) ||
      (strcmp(side, "source") && strcmp(side, "parent")) ||
      !lc_host_get(request, "joinNonce", nonce, 65) || !lc_host_unhex(nonce, key, 32) || !lc_host_nonzero(key, 32)) return false;
  *source = !strcmp(side, "source");
  const char *const parent_fields[] = {
    "version", "operation", "generation", "policy", "policyGeneration", LC_HOST_WORKTREE_CONTEXT_FIELDS,
    "joinNonce", "side", "parentFd",
  };
  const char *const source_fields[] = {
    "version", "operation", "generation", "policy", "policyGeneration", LC_HOST_WORKTREE_CONTEXT_FIELDS,
    "joinNonce", "side", "sourceFd", "metadataSHA256", "commonDirectory", LC_HOST_WORKTREE_WRITER_RIGHTS,
  };
  xpc_object_t fd = xpc_dictionary_get_value(request, *source ? "sourceFd" : "parentFd");
  return fd && xpc_get_type(fd) == XPC_TYPE_FD && (*source
    ? lc_host_fields(request, source_fields, sizeof(source_fields) / sizeof(source_fields[0]))
    : lc_host_fields(request, parent_fields, sizeof(parent_fields) / sizeof(parent_fields[0])));
}

/* A received event can outlive its callback. Delete its boxed descriptor
 * rights explicitly before replying, even when XPC still owns the dictionary. */
static inline void lc_host_worktree_discharge_request(xpc_object_t request) {
  static const char *const rights[] = { "sourceFd", "parentFd", LC_HOST_WORKTREE_WRITER_RIGHTS };
  for (size_t i = 0; i < sizeof(rights) / sizeof(rights[0]); i++)
    xpc_dictionary_set_value(request, rights[i], NULL);
}

static inline void lc_host_worktree_drop(lc_host_worktree_pending *slot) {
  if (slot->request) {
    lc_host_worktree_discharge_request(slot->request);
    xpc_release(slot->request);
  }
  if (slot->envelope) xpc_release(slot->envelope);
  if (slot->peer) xpc_release(slot->peer);
  memset(slot, 0, sizeof(*slot));
}

static inline xpc_object_t lc_host_worktree_pair(const lc_host_approval *approval,
    xpc_object_t source, xpc_object_t parent, const char nonce[65]) {
  static const char *const fields[] = {
    "version", "generation", "policy", "policyGeneration", LC_HOST_WORKTREE_CONTEXT_FIELDS,
  };
  xpc_object_t combined = xpc_dictionary_create(NULL, NULL, 0);
  lc_host_put(combined, "operation", "observeWorktreeParent");
  for (size_t i = 0; i < sizeof(fields) / sizeof(fields[0]); i++) {
    xpc_object_t left = xpc_dictionary_get_value(source, fields[i]);
    xpc_object_t right = xpc_dictionary_get_value(parent, fields[i]);
    if (!left || !right || xpc_get_type(left) != XPC_TYPE_DATA || xpc_get_type(right) != XPC_TYPE_DATA || !xpc_equal(left, right)) {
      xpc_release(combined);
      return lc_host_reply("unavailable", "worktreePairIdentityConflict");
    }
    xpc_dictionary_set_value(combined, fields[i], left);
  }
  xpc_dictionary_set_value(combined, "sourceFd", xpc_dictionary_get_value(source, "sourceFd"));
  xpc_dictionary_set_value(combined, "parentFd", xpc_dictionary_get_value(parent, "parentFd"));
  xpc_object_t reply = lc_host_observe_worktree_parent(approval, combined);
  xpc_release(combined);
  char observed[65];
  if (lc_host_get(reply, "observationSHA256", observed, sizeof(observed))) {
    static const char domain[] = "LegionCode/observe-worktree-pair/v1";
    unsigned char digest[32]; char hex[65]; CC_SHA256_CTX hash;
    CC_SHA256_Init(&hash); CC_SHA256_Update(&hash, domain, sizeof(domain));
    CC_SHA256_Update(&hash, nonce, 65); CC_SHA256_Update(&hash, observed, 65);
    CC_SHA256_Final(digest, &hash); lc_host_hex(digest, 32, hex, sizeof(hex));
    char writer_receipt[65];
    lc_worktree_writer_observation writers = lc_host_observe_worktree_writers(approval, source, hex, writer_receipt);
    if (writers != LC_WORKTREE_WRITERS_OBSERVED) {
      xpc_release(reply);
      return writers == LC_WORKTREE_WRITERS_UNKNOWN
        ? lc_host_reply("unknown", "worktreeWriterLoanUnconfirmed")
        : lc_host_reply("unavailable", "worktreeWritersUnavailable");
    }
    lc_host_put(reply, "joinSHA256", hex);
    lc_host_put(reply, "writerObservationSHA256", writer_receipt);
  }
  return reply;
}
#endif
