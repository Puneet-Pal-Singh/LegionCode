#ifndef LEGIONCODE_HOST_WRITER_CONTRACT_H
#define LEGIONCODE_HOST_WRITER_CONTRACT_H
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/* Minimal private interop header, usable by the existing physical writer
 * without adding XPC/Security/framework dependencies to its ordinary helper. */
typedef struct { uint64_t device, inode; } lc_host_file_identity;
typedef struct {
  uint32_t abi, actor_uid, execution_uid, reserved;
  lc_host_file_identity root, namespace, fence;
  unsigned char principal_guid[16];
  unsigned char scope_sha256[32], capability_sha256[32], policy_sha256[32];
  unsigned char resource_id[32], broker_resource_generation[32], approved_policy_generation[32];
} lc_host_writer_binding;
_Static_assert(sizeof(lc_host_writer_binding) == 272, "Native host writer binding ABI");

/* A separate purpose and wire version leave the installed single-writer ABI
 * unchanged. Each half's WAL commits to the whole operation and its role. */
#define LC_HOST_WORKTREE_WRITER_VERSION 1U
typedef struct {
  uint32_t version, reserved;
  lc_host_writer_binding workspace;
  lc_host_file_identity common, common_fence, parent;
  unsigned char operation_sha256[32], metadata_sha256[32];
} lc_host_worktree_writer_binding;
_Static_assert(sizeof(lc_host_worktree_writer_binding) == 392, "Managed worktree writer binding ABI");

static inline bool lc_host_worktree_writer_locations_valid(const lc_host_worktree_writer_binding *binding) {
  const lc_host_file_identity originals[] = {
    binding->workspace.root, binding->workspace.fence, binding->workspace.namespace,
    binding->common, binding->common_fence, binding->parent,
  };
  for (size_t i = 0; i < sizeof(originals) / sizeof(originals[0]); i++) {
    if (!originals[i].inode) return false;
    for (size_t j = 0; j < i; j++)
      if (originals[i].device == originals[j].device && originals[i].inode == originals[j].inode) return false;
  }
  return true;
}

typedef enum {
  LC_HOST_WORKTREE_WRITER_PREPARE = 1,
  LC_HOST_WORKTREE_WRITER_ASSERT,
  LC_HOST_WORKTREE_WRITER_COMPLETE,
} lc_host_worktree_writer_action;

/* Implemented ONLY by the canonical writer/WAL owner. No successful stub or
 * undefined-symbol linker bypass is permitted when integration is absent.
 *
 * prepare verifies ORIGINAL namespace/root/fence identity and persists the UID
 * obligation before access provisioning/children. OFD locking is not provenance.
 * Ordinary actor acquisition retains its geteuid checks; this is a separate
 * privileged path. Root-protected issuer/reservation/gate authorizes cleanup;
 * actor-owned WAL only denies conflicting acquisition.
 *
 * complete follows zero UID membership, bootstrap/control reaping, pipe closure
 * and access restoration. It discharges ONLY UID/access obligation, not original
 * operation drainage, broker FD close, whole-attempt settlement or writer release.
 * Unknown/conflicting/unsupported WAL records fail closed for every profile. */
/* The canonical implementation defines LC_HOST_WRITER_PROVIDER before including
 * this header. Only the broker consumer has optional-import declarations. */
#if defined(LC_HOST_WRITER_PROVIDER)
#define LC_HOST_WRITER_IMPORT
#elif defined(__APPLE__)
#define LC_HOST_WRITER_IMPORT __attribute__((weak_import))
#else
#define LC_HOST_WRITER_IMPORT __attribute__((weak))
#endif
extern bool lc_writer_host_resource_prepare(int fence_fd, int root_fd, int namespace_fd, const lc_host_writer_binding *) LC_HOST_WRITER_IMPORT;
extern bool lc_writer_host_resource_assert(int fence_fd, int root_fd, int namespace_fd, const lc_host_writer_binding *) LC_HOST_WRITER_IMPORT;
extern bool lc_writer_host_resource_complete(int fence_fd, int root_fd, int namespace_fd, const lc_host_writer_binding *) LC_HOST_WRITER_IMPORT;
/* Only the original protected worktree owner calls this. PREPARE follows a
 * durable root-owned record covering both obligations. Failure may leave one
 * or both obligations pending. COMPLETE requires original process/ACL cleanup
 * and that same durable record, including when retrying an interrupted V pair. */
extern bool lc_writer_host_worktree_resource(int source_fd, int source_fence_fd,
    int namespace_fd, int common_fd, int common_fence_fd, int parent_fd,
    const lc_host_worktree_writer_binding *, lc_host_worktree_writer_action) LC_HOST_WRITER_IMPORT;
#undef LC_HOST_WRITER_IMPORT
#endif
