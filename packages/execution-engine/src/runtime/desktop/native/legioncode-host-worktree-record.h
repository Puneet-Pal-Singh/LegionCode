#ifndef LEGIONCODE_HOST_WORKTREE_RECORD_H
#define LEGIONCODE_HOST_WORKTREE_RECORD_H
#include "legioncode-host-worktree-parent.h"

#define LC_HOST_WORKTREE_RECORD_VERSION 1U
#define LC_HOST_WORKTREE_RECORD_PURPOSE 3U
#define LC_HOST_WORKTREE_RECORD_SUFFIX ".worktree"

typedef enum { LC_WORKTREE_WRITER_INTENT = 1, LC_WORKTREE_WRITERS_PREPARED } lc_host_worktree_record_phase;
typedef struct {
  uint32_t version, bytes, purpose, phase;
  lc_host_worktree_writer_binding writers;
  lc_host_principal principal;
  uint64_t slot_generation, source_birth, common_birth, parent_birth;
  unsigned char operation_id[16], base_sha[32], request_sha256[32];
  uint32_t base_bytes, reserved;
  char boot[40], generation[65];
  _Alignas(8) unsigned char digest[32];
} lc_host_worktree_record;
_Static_assert(offsetof(lc_host_worktree_record, digest) + 32 == sizeof(lc_host_worktree_record),
  "Protected worktree digest covers the complete record body");

typedef struct {
  int source, source_fence, namespace, common, common_fence, parent;
} lc_host_worktree_originals;
typedef struct {
  char source[PATH_MAX], common[PATH_MAX], parent[PATH_MAX], destination_leaf[64];
} lc_host_worktree_paths;

/* Use the existing resource namespace, so a broker that only understands v6
 * cannot silently treat a paired operation as retired. */
static inline void lc_host_worktree_record_name(const unsigned char capability[32], char out[96]) {
  char hex[65]; lc_host_hex(capability, 32, hex, sizeof(hex));
  snprintf(out, 96, "resource.%s" LC_HOST_WORKTREE_RECORD_SUFFIX, hex);
}
static inline bool lc_host_worktree_record_named(const char *name) {
  return strlen(name) == 73 + sizeof(LC_HOST_WORKTREE_RECORD_SUFFIX) - 1 &&
    !strncmp(name, "resource.", 9) && !strcmp(name + 73, LC_HOST_WORKTREE_RECORD_SUFFIX);
}
static inline bool lc_host_worktree_access_owner_name(const char *name, char owner[96]) {
  size_t length = strlen(name), suffix = sizeof(".access") - 1;
  if (length <= suffix || length - suffix >= 96 || strcmp(name + length - suffix, ".access")) return false;
  memcpy(owner, name, length - suffix); owner[length - suffix] = 0;
  return lc_host_worktree_record_named(owner);
}

static inline bool lc_host_worktree_operation_commitment(const lc_host_worktree_record *record, unsigned char out[32]) {
  static const char domain[] = "LegionCode/native-host/worktree-intent/v1";
  unsigned char identity[36]; CC_SHA256_CTX hash;
  lc_put64(identity, record->slot_generation);
  lc_put64(identity + 8, record->source_birth);
  lc_put64(identity + 16, record->common_birth);
  lc_put64(identity + 24, record->parent_birth);
  lc_put32(identity + 32, record->base_bytes);
  return CC_SHA256_Init(&hash) && CC_SHA256_Update(&hash, domain, sizeof(domain)) &&
    CC_SHA256_Update(&hash, identity, sizeof(identity)) &&
    CC_SHA256_Update(&hash, record->boot, sizeof(record->boot)) &&
    CC_SHA256_Update(&hash, record->generation, sizeof(record->generation)) &&
    CC_SHA256_Update(&hash, record->request_sha256, sizeof(record->request_sha256)) &&
    CC_SHA256_Update(&hash, record->operation_id, sizeof(record->operation_id)) &&
    CC_SHA256_Update(&hash, record->base_sha, sizeof(record->base_sha)) && CC_SHA256_Final(out, &hash);
}

static inline bool lc_host_worktree_record_valid(const char *name, const lc_host_worktree_record *record) {
  const lc_host_writer_binding *workspace = &record->writers.workspace;
  char expected[96]; lc_host_worktree_record_name(workspace->capability_sha256, expected);
  unsigned char generation[32], operation[32], digest[32];
  CC_SHA256(record, (CC_LONG)offsetof(lc_host_worktree_record, digest), digest);
  return !strcmp(name, expected) && record->version == LC_HOST_WORKTREE_RECORD_VERSION &&
    record->bytes == sizeof(*record) && record->purpose == LC_HOST_WORKTREE_RECORD_PURPOSE &&
    (record->phase == LC_WORKTREE_WRITER_INTENT || record->phase == LC_WORKTREE_WRITERS_PREPARED) &&
    !record->reserved && record->writers.version == LC_HOST_WORKTREE_WRITER_VERSION && !record->writers.reserved &&
    workspace->abi == LC_HOST_ABI && !workspace->reserved && workspace->actor_uid >= 501 &&
    workspace->actor_uid < UINT32_MAX && record->principal.uid > 501 && record->principal.uid < UINT32_MAX &&
    record->principal.gid > 501 && record->principal.gid < UINT32_MAX &&
    workspace->actor_uid != record->principal.uid && workspace->execution_uid == record->principal.uid &&
    lc_host_nonzero(record->principal.guid, sizeof(record->principal.guid)) &&
    !memcmp(record->principal.guid, workspace->principal_guid, sizeof(record->principal.guid)) &&
    record->slot_generation && lc_host_worktree_writer_locations_valid(&record->writers) &&
    lc_host_nonzero(workspace->capability_sha256, 32) && lc_host_nonzero(workspace->scope_sha256, 32) &&
    lc_host_nonzero(workspace->policy_sha256, 32) && lc_host_nonzero(workspace->approved_policy_generation, 32) &&
    lc_host_nonzero(workspace->resource_id, 32) && lc_host_nonzero(workspace->broker_resource_generation, 32) &&
    lc_host_nonzero(record->writers.operation_sha256, 32) && lc_host_nonzero(record->writers.metadata_sha256, 32) &&
    lc_host_nonzero(record->request_sha256, sizeof(record->request_sha256)) &&
    lc_host_nonzero(record->operation_id, sizeof(record->operation_id)) &&
    (record->base_bytes == 20 || record->base_bytes == 32) &&
    lc_host_nonzero(record->base_sha, record->base_bytes) &&
    !lc_host_nonzero(record->base_sha + record->base_bytes, sizeof(record->base_sha) - record->base_bytes) &&
    lc_host_boot_field(record->boot) && record->generation[64] == 0 &&
    lc_host_unhex(record->generation, generation, sizeof(generation)) && lc_host_nonzero(generation, sizeof(generation)) &&
    lc_host_worktree_operation_commitment(record, operation) &&
    !memcmp(operation, record->writers.operation_sha256, sizeof(operation)) &&
    !memcmp(digest, record->digest, sizeof(digest));
}

static inline bool lc_host_worktree_state_current(int state) {
  struct stat held, named;
  return lc_host_protected_fd(state, true) && !fstat(state, &held) && !lstat(LC_HOST_STATE, &named) &&
    S_ISDIR(named.st_mode) && held.st_dev == named.st_dev && held.st_ino == named.st_ino;
}

static inline bool lc_host_worktree_record_read(int state, const char *name, lc_host_worktree_record *record,
    bool synchronize) {
  if (!lc_host_worktree_record_named(name) || !lc_host_worktree_state_current(state)) return false;
  int fd = openat(state, name, (synchronize ? O_RDWR : O_RDONLY) | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK);
  if (fd < 0) return false;
  struct stat held, named;
  bool okay = lc_host_protected_fd(fd, false) && !fstat(fd, &held) && held.st_nlink == 1 &&
    (held.st_mode & 07777) == 0600 && held.st_size == sizeof(*record) &&
    lc_host_io(fd, record, sizeof(*record), false) && lc_host_worktree_record_valid(name, record) &&
    (!synchronize || (lc_host_sync(fd) && lc_host_sync(state))) &&
    !fstatat(state, name, &named, AT_SYMLINK_NOFOLLOW) &&
    S_ISREG(named.st_mode) && held.st_dev == named.st_dev && held.st_ino == named.st_ino;
  if (close(fd)) okay = false;
  return okay && lc_host_worktree_state_current(state);
}

/* Same protected file/fsync/rename discipline as the existing scope owner.
 * Leave a failed .next in place. Every scanner treats it as unknown. */
static inline bool lc_host_worktree_record_publish(int state, const char *name,
    const lc_host_worktree_record *expected, lc_host_worktree_record *next) {
  char temporary[112]; snprintf(temporary, sizeof(temporary), "%s.next", name);
  CC_SHA256(next, (CC_LONG)offsetof(lc_host_worktree_record, digest), next->digest);
  if (getuid() || geteuid() || !lc_host_worktree_state_current(state) ||
      !lc_host_worktree_record_valid(name, next)) return false;
  int fd = openat(state, temporary, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
  if (fd < 0) return false;
  bool okay = lc_host_protected_fd(fd, false) && lc_host_io(fd, next, sizeof(*next), true) && lc_host_sync(fd);
  if (close(fd)) okay = false;
  if (!okay || !lc_host_worktree_state_current(state)) return false;
  lc_host_worktree_record persisted;
  if (expected) {
    if (!lc_host_worktree_record_read(state, name, &persisted, false) || memcmp(&persisted, expected, sizeof(persisted)) ||
        renameat(state, temporary, state, name)) return false;
  } else if (renameatx_np(state, temporary, state, name, RENAME_EXCL)) return false;
  return lc_host_sync(state) && lc_host_worktree_record_read(state, name, &persisted, false) &&
    !memcmp(&persisted, next, sizeof(persisted));
}

static inline bool lc_host_worktree_original_paths(const lc_host_approval *approval,
    const lc_host_worktree_record *record, const lc_host_worktree_originals *originals, lc_host_worktree_paths *paths) {
  const lc_host_worktree_writer_binding *writers = &record->writers;
  uid_t actor = writers->workspace.actor_uid;
  char operation[33];
  if (!lc_host_worktree_directory(originals->source, actor, writers->workspace.root.device,
        writers->workspace.root.inode, record->source_birth, paths->source) ||
      !lc_host_worktree_directory(originals->common, actor, writers->common.device,
        writers->common.inode, record->common_birth, paths->common) ||
      !lc_host_worktree_directory(originals->parent, actor, writers->parent.device,
        writers->parent.inode, record->parent_birth, paths->parent) ||
      !lc_host_worktree_user_path(approval, paths->source) || !lc_host_worktree_user_path(approval, paths->common) ||
      !lc_host_worktree_user_path(approval, paths->parent) || lc_host_beneath(paths->source, paths->parent) ||
      lc_host_beneath(paths->common, paths->parent) || lc_host_beneath(approval->writer_namespace_path, paths->parent) ||
      !lc_host_hex(record->operation_id, sizeof(record->operation_id), operation, sizeof(operation))) return false;
  int bytes = snprintf(paths->destination_leaf, sizeof(paths->destination_leaf), "legioncode-worktree-%s", operation);
  return bytes > 0 && bytes < (int)sizeof(paths->destination_leaf);
}
static inline bool lc_host_worktree_originals_current(const lc_host_approval *approval,
    const lc_host_worktree_record *record, const lc_host_worktree_originals *originals) {
  lc_host_worktree_paths paths;
  struct stat candidate;
  return lc_host_worktree_original_paths(approval, record, originals, &paths) &&
    fstatat(originals->parent, paths.destination_leaf, &candidate, AT_SYMLINK_NOFOLLOW) && errno == ENOENT;
}

static inline bool lc_host_worktree_principal_current(int state, const lc_host_approval *approval,
    const lc_host_worktree_record *record) {
  for (size_t i = 0; i < approval->principal_count; i++) {
    const lc_host_principal *installed = &approval->principals[i];
    if (installed->uid == record->principal.uid && installed->gid == record->principal.gid &&
        !memcmp(installed->guid, record->principal.guid, sizeof(installed->guid)))
      return lc_host_reservation_current(state, approval, &record->writers.workspace, record->slot_generation) &&
        lc_host_principal_valid(installed);
  }
  return false;
}

static inline bool lc_host_worktree_record_current(int state, const lc_host_approval *approval,
    const lc_host_worktree_record *record) {
  const lc_host_writer_binding *workspace = &record->writers.workspace;
  char boot[40]; unsigned char policy[32], generation[32];
  return approval->qualified && !approval->reauthorization_sealed && lc_host_worktree_state_current(state) &&
    lc_host_boot(boot) && !memcmp(boot, record->boot, sizeof(boot)) &&
    !memcmp(record->generation, approval->generation, sizeof(record->generation)) &&
    workspace->actor_uid == approval->actor && lc_host_same(workspace->namespace, approval->writer_namespace) &&
    lc_host_unhex(approval->policy, policy, sizeof(policy)) && !memcmp(policy, workspace->policy_sha256, sizeof(policy)) &&
    lc_host_unhex(approval->policy_generation, generation, sizeof(generation)) &&
    !memcmp(generation, workspace->approved_policy_generation, sizeof(generation)) &&
    lc_host_worktree_principal_current(state, approval, record);
}

/* Private producer for the original non-Turn owner. Only the root broker
 * supplies the capability and current principal reservation. This transition
 * has no creator or ACL authority. Recovery here uses the same boot, approval
 * and original OFDs. Disk evidence alone cannot reconstruct those resources. */
static inline bool lc_host_worktree_record_prepare(int state, const lc_host_approval *approval,
    const lc_host_worktree_record *admitted, const lc_host_worktree_originals *originals) {
  lc_host_worktree_record intent = *admitted;
  const lc_host_worktree_writer_binding *writers = &intent.writers;
  const lc_host_writer_binding *workspace = &writers->workspace;
  char name[96], temporary[112];
  if (&lc_writer_host_worktree_resource == NULL || !lc_host_worktree_record_current(state, approval, &intent) ||
      !lc_host_worktree_originals_current(approval, &intent, originals)) return false;
  lc_host_worktree_record_name(workspace->capability_sha256, name);
  snprintf(temporary, sizeof(temporary), "%s.next", name);
  struct stat pending;
  if (!fstatat(state, temporary, &pending, AT_SYMLINK_NOFOLLOW) || errno != ENOENT) return false;
  intent.phase = LC_WORKTREE_WRITER_INTENT;
  if (!lc_host_worktree_operation_commitment(&intent, intent.writers.operation_sha256)) return false;
  CC_SHA256(&intent, (CC_LONG)offsetof(lc_host_worktree_record, digest), intent.digest);
  if (!lc_host_worktree_record_valid(name, &intent)) return false;
  lc_host_worktree_record persisted;
  if (!fstatat(state, name, &pending, AT_SYMLINK_NOFOLLOW)) {
    if (!lc_host_worktree_record_read(state, name, &persisted, true)) return false;
    lc_host_worktree_record original = persisted;
    original.phase = LC_WORKTREE_WRITER_INTENT;
    CC_SHA256(&original, (CC_LONG)offsetof(lc_host_worktree_record, digest), original.digest);
    if (memcmp(&original, &intent, sizeof(original))) return false;
  } else {
    if (errno != ENOENT || !lc_host_worktree_record_publish(state, name, NULL, &intent)) return false;
    persisted = intent;
  }
  lc_host_worktree_writer_action action = persisted.phase == LC_WORKTREE_WRITERS_PREPARED
    ? LC_HOST_WORKTREE_WRITER_ASSERT : LC_HOST_WORKTREE_WRITER_PREPARE;
  if (!lc_writer_host_worktree_resource(originals->source, originals->source_fence, originals->namespace,
      originals->common, originals->common_fence, originals->parent, writers, action) ||
      !lc_host_worktree_originals_current(approval, &intent, originals)) return false;
  if (action == LC_HOST_WORKTREE_WRITER_ASSERT) return true;
  lc_host_worktree_record prepared = persisted;
  prepared.phase = LC_WORKTREE_WRITERS_PREPARED;
  return lc_host_worktree_record_publish(state, name, &persisted, &prepared);
}
#endif
