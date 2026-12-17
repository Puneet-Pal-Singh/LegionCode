/* Private privileged adapter for the existing physical-writer WAL.
 *
 * This is linked only into the approved root broker. Its caller must already
 * have authenticated the installed bridge, received the ORIGINAL borrowed
 * descriptors from the physical writer and validated its protected principal
 * reservation, resource generation and creator/cleanup gate. Neither a lock
 * query nor actor-writable WAL bytes establish that provenance.
 *
 * The three host-resource entry points do not acquire/unlock a writer, signal
 * a process, restore access, release a descriptor or settle a Turn. The separate
 * setup acquisition entry below delegates ONLY to the canonical actor codec.
 * In particular, host-resource complete() is
 * called only AFTER independent UID/control/pipe/access closure. It discharges
 * the exact UID/access obligation, leaving child and host obligations intact.
 */
#define _DARWIN_C_SOURCE 1
#define LC_HOST_WRITER_PROVIDER 1
#include "legioncode-host-writer-contract.h"
#include "legioncode-child-intent.h"
#include "legioncode-host-setup-contract.h"

#if defined(__APPLE__)
#include <inttypes.h>
#include <stdio.h>

typedef struct {
  lc_child_intent header;
  unsigned char binding[32], reservation[32];
} lc_host_wal_scope;

static bool nonzero(const unsigned char *bytes, size_t size) {
  unsigned char value = 0;
  for (size_t i = 0; i < size; ++i) value |= bytes[i];
  return value != 0;
}

static bool same_file(const struct stat *file, lc_host_file_identity expected) {
  return (uint64_t)file->st_dev == expected.device &&
    (uint64_t)file->st_ino == expected.inode;
}

/* An explicit encoding avoids native padding/byte order in durable digests. */
static bool encode_binding(const lc_host_writer_binding *binding, unsigned char bytes[272]) {
  if (!binding || binding->abi != 1 || binding->reserved ||
      binding->actor_uid < 501 || binding->actor_uid == UINT32_MAX ||
      binding->execution_uid <= 501 || binding->execution_uid == UINT32_MAX ||
      binding->actor_uid == binding->execution_uid ||
      !binding->root.inode || !binding->namespace.inode || !binding->fence.inode ||
      !nonzero(binding->principal_guid, 16) || !nonzero(binding->scope_sha256, 32) ||
      !nonzero(binding->capability_sha256, 32) || !nonzero(binding->policy_sha256, 32) ||
      !nonzero(binding->resource_id, 32) || !nonzero(binding->broker_resource_generation, 32) ||
      !nonzero(binding->approved_policy_generation, 32)) return false;
  lc_put32(bytes, binding->abi); lc_put32(bytes + 4, binding->actor_uid);
  lc_put32(bytes + 8, binding->execution_uid); lc_put32(bytes + 12, 0);
  lc_put64(bytes + 16, binding->root.device); lc_put64(bytes + 24, binding->root.inode);
  lc_put64(bytes + 32, binding->namespace.device); lc_put64(bytes + 40, binding->namespace.inode);
  lc_put64(bytes + 48, binding->fence.device); lc_put64(bytes + 56, binding->fence.inode);
  memcpy(bytes + 64, binding->principal_guid, 16);
  memcpy(bytes + 80, binding->scope_sha256, 32);
  memcpy(bytes + 112, binding->capability_sha256, 32);
  memcpy(bytes + 144, binding->policy_sha256, 32);
  memcpy(bytes + 176, binding->resource_id, 32);
  memcpy(bytes + 208, binding->broker_resource_generation, 32);
  memcpy(bytes + 240, binding->approved_policy_generation, 32);
  return true;
}

static bool digest_scope(const unsigned char bytes[272], lc_host_wal_scope *scope) {
  static const unsigned char binding_domain[] = "LegionCode/host-writer-binding/v1";
  static const unsigned char reservation_domain[] = "LegionCode/host-uid-reservation/v1";
  CC_SHA256_CTX hash;
  if (!CC_SHA256_Init(&hash) || !CC_SHA256_Update(&hash, binding_domain, sizeof(binding_domain)) ||
      !CC_SHA256_Update(&hash, bytes, 272) || !CC_SHA256_Final(scope->binding, &hash)) return false;
  if (!CC_SHA256_Init(&hash) || !CC_SHA256_Update(&hash, reservation_domain, sizeof(reservation_domain)) ||
      !CC_SHA256_Update(&hash, bytes, 272) || !CC_SHA256_Final(scope->reservation, &hash)) return false;
  return true;
}

static bool original_header(int fence, int root, int directory, uint32_t actor, lc_writer_fence_kind kind,
    lc_host_file_identity root_identity, lc_host_file_identity namespace_identity,
    lc_host_file_identity fence_identity, lc_child_intent *header) {
  struct stat workspace, namespace, file;
  if (getuid() != 0 || geteuid() != 0 ||
      fstat(root, &workspace) || !S_ISDIR(workspace.st_mode) || workspace.st_uid != actor ||
      !same_file(&workspace, root_identity) ||
      fstat(directory, &namespace) || !S_ISDIR(namespace.st_mode) || namespace.st_uid != actor ||
      (namespace.st_mode & 0777) != 0700 || !same_file(&namespace, namespace_identity) ||
      fstat(fence, &file) || !same_file(&file, fence_identity) ||
      !lc_writer_named_fence(fence, directory, &workspace, &file, actor, kind)) return false;
  /* The root broker only borrows the original description. Never run the
   * ordinary actor's byte0 acquisition while checking the packaged writer. */
  return lc_io(fence, header->bytes, sizeof(header->bytes), 0, false) &&
    lc_record_valid(header, 1) && header->bytes[8] == 'H' &&
    lc_get64(header->bytes + 24) == root_identity.device &&
    lc_get64(header->bytes + 32) == root_identity.inode &&
    lc_get64(header->bytes + 40) == namespace_identity.device &&
    lc_get64(header->bytes + 48) == namespace_identity.inode &&
    lc_get64(header->bytes + 56) == fence_identity.device &&
    lc_get64(header->bytes + 64) == fence_identity.inode;
}

static bool original_scope(int fence, int root, int directory,
    const lc_host_writer_binding *binding, lc_host_wal_scope *scope) {
  unsigned char bytes[272];
  return encode_binding(binding, bytes) &&
    original_header(fence, root, directory, binding->actor_uid, LC_WRITER_WORKSPACE,
      binding->root, binding->namespace, binding->fence, &scope->header) && digest_scope(bytes, scope);
}

#include "legioncode-host-setup-writer.h"

static bool host_resource_action(int fence, int root, int directory,
                                 const lc_host_writer_binding *binding, lc_host_wal_action action) {
  lc_host_wal_scope scope;
  return original_scope(fence, root, directory, binding, &scope) &&
    lc_host_resource_action(fence, &scope.header, binding->actor_uid, binding->execution_uid,
      scope.binding, scope.reservation, binding->capability_sha256, action);
}

bool lc_writer_host_resource_prepare(int fence, int root, int directory,
                                     const lc_host_writer_binding *binding) {
  return host_resource_action(fence, root, directory, binding, LC_HOST_WAL_PREPARE);
}

bool lc_writer_host_resource_assert(int fence, int root, int directory,
                                    const lc_host_writer_binding *binding) {
  return host_resource_action(fence, root, directory, binding, LC_HOST_WAL_ASSERT);
}

bool lc_writer_host_resource_complete(int fence, int root, int directory,
                                      const lc_host_writer_binding *binding) {
  return host_resource_action(fence, root, directory, binding, LC_HOST_WAL_COMPLETE);
}

static bool encode_worktree_binding(const lc_host_worktree_writer_binding *binding, unsigned char bytes[392]) {
  if (!binding || binding->version != LC_HOST_WORKTREE_WRITER_VERSION || binding->reserved ||
      !encode_binding(&binding->workspace, bytes + 8) ||
      !nonzero(binding->operation_sha256, 32) || !nonzero(binding->metadata_sha256, 32) ||
      !lc_host_worktree_writer_locations_valid(binding)) return false;
  const lc_host_file_identity originals[] = { binding->common, binding->common_fence, binding->parent };
  lc_put32(bytes, binding->version);
  lc_put32(bytes + 4, 0);
  for (size_t i = 0; i < sizeof(originals) / sizeof(originals[0]); i++) {
    size_t offset = 280 + i * 16;
    lc_put64(bytes + offset, originals[i].device);
    lc_put64(bytes + offset + 8, originals[i].inode);
  }
  memcpy(bytes + 328, binding->operation_sha256, 32);
  memcpy(bytes + 360, binding->metadata_sha256, 32);
  return true;
}

static bool digest_worktree_scope(const unsigned char bytes[392], unsigned char role, lc_host_wal_scope *scope) {
  static const unsigned char binding_domain[] = "LegionCode/worktree-writer-binding/v1";
  static const unsigned char reservation_domain[] = "LegionCode/worktree-uid-reservation/v1";
  CC_SHA256_CTX hash;
  return CC_SHA256_Init(&hash) && CC_SHA256_Update(&hash, binding_domain, sizeof(binding_domain)) &&
    CC_SHA256_Update(&hash, &role, 1) && CC_SHA256_Update(&hash, bytes, 392) && CC_SHA256_Final(scope->binding, &hash) &&
    CC_SHA256_Init(&hash) && CC_SHA256_Update(&hash, reservation_domain, sizeof(reservation_domain)) &&
    CC_SHA256_Update(&hash, &role, 1) && CC_SHA256_Update(&hash, bytes, 392) && CC_SHA256_Final(scope->reservation, &hash);
}

static bool worktree_wal_action(int fence, const lc_host_wal_scope *scope,
    const lc_host_writer_binding *workspace, lc_host_wal_action action) {
  return lc_host_resource_action(fence, &scope->header, workspace->actor_uid, workspace->execution_uid,
    scope->binding, scope->reservation, workspace->capability_sha256, action);
}

bool lc_writer_host_worktree_resource(int source, int source_fence, int directory, int common, int common_fence, int parent,
    const lc_host_worktree_writer_binding *binding, lc_host_worktree_writer_action action) {
  unsigned char bytes[392]; struct stat destination_parent;
  lc_host_wal_scope source_scope, common_scope;
  if (!encode_worktree_binding(binding, bytes)) return false;
  const lc_host_writer_binding *workspace = &binding->workspace;
  if (!original_header(source_fence, source, directory, workspace->actor_uid, LC_WRITER_WORKSPACE,
        workspace->root, workspace->namespace, workspace->fence, &source_scope.header) ||
      !original_header(common_fence, common, directory, workspace->actor_uid, LC_WRITER_GIT_COMMON,
        binding->common, workspace->namespace, binding->common_fence, &common_scope.header) ||
      fstat(parent, &destination_parent) || !S_ISDIR(destination_parent.st_mode) ||
      destination_parent.st_uid != workspace->actor_uid || !same_file(&destination_parent, binding->parent) ||
      !digest_worktree_scope(bytes, 'S', &source_scope) || !digest_worktree_scope(bytes, 'C', &common_scope)) return false;
  if (action == LC_HOST_WORKTREE_WRITER_PREPARE) {
    /* A partial prepare keeps its U. Only both asserted obligations can admit
     * a creator, and cleanup never guesses whether the second append stuck. */
    if (!worktree_wal_action(source_fence, &source_scope, workspace, LC_HOST_WAL_PREPARE) ||
        !worktree_wal_action(common_fence, &common_scope, workspace, LC_HOST_WAL_PREPARE)) return false;
  } else if (action == LC_HOST_WORKTREE_WRITER_COMPLETE) {
    /* Both halves must belong to this resource before writing either V. The
     * original owner has already closed physical effects. Common completes
     * first so an interrupted completion leaves the source fenced. */
    return worktree_wal_action(source_fence, &source_scope, workspace, LC_HOST_WAL_CHECK_COMPLETION) &&
      worktree_wal_action(common_fence, &common_scope, workspace, LC_HOST_WAL_CHECK_COMPLETION) &&
      worktree_wal_action(common_fence, &common_scope, workspace, LC_HOST_WAL_COMPLETE) &&
      worktree_wal_action(source_fence, &source_scope, workspace, LC_HOST_WAL_COMPLETE);
  } else if (action != LC_HOST_WORKTREE_WRITER_ASSERT) return false;
  return worktree_wal_action(source_fence, &source_scope, workspace, LC_HOST_WAL_ASSERT) &&
    worktree_wal_action(common_fence, &common_scope, workspace, LC_HOST_WAL_ASSERT);
}
#else
bool lc_writer_host_resource_prepare(int fence, int root, int directory, const lc_host_writer_binding *binding) {
  (void)fence; (void)root; (void)directory; (void)binding; return false;
}
bool lc_writer_host_resource_assert(int fence, int root, int directory, const lc_host_writer_binding *binding) {
  (void)fence; (void)root; (void)directory; (void)binding; return false;
}
bool lc_writer_host_resource_complete(int fence, int root, int directory, const lc_host_writer_binding *binding) {
  (void)fence; (void)root; (void)directory; (void)binding; return false;
}
bool lc_writer_host_worktree_resource(int source, int source_fence, int directory, int common, int common_fence, int parent,
    const lc_host_worktree_writer_binding *binding, lc_host_worktree_writer_action action) {
  (void)source; (void)source_fence; (void)directory; (void)common; (void)common_fence; (void)parent;
  (void)binding; (void)action; return false;
}
#endif
