#ifndef LEGIONCODE_HOST_WORKTREE_ACCESS_H
#define LEGIONCODE_HOST_WORKTREE_ACCESS_H
#include "legioncode-host-access.h"
#include "legioncode-host-record.h"

typedef struct {
  bool owns_journal, closed;
  char journal_name[112];
  unsigned char command_ids[1][32];
  lc_host_worktree_record record;
  lc_host_access access;
} lc_host_worktree_access;

/* Walk up from an original directory right. A named absolute path may confirm
 * an ancestor but never supplies the descriptor for its ACL. */
static inline bool lc_host_worktree_access_ancestors(lc_host_access *access,
    const lc_host_approval *approval, int root, const char *path) {
  char expected[PATH_MAX]; strcpy(expected, path);
  int current = fcntl(root, F_DUPFD_CLOEXEC, 11);
  if (current < 0) return false;
  bool okay = true;
  for (;;) {
    char *slash = strrchr(expected, '/');
    if (!slash) { okay = false; break; }
    if (slash == expected) break;
    *slash = 0;
    int parent = openat(current, "..", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (close(current)) { access->unknown = true; okay = false; }
    current = parent;
    char actual[PATH_MAX]; struct stat held, named;
    if (!okay || current < 0 || fcntl(current, F_GETPATH, actual) || strcmp(actual, expected) ||
        !lc_host_absolute(expected) || fstat(current, &held) || lstat(expected, &named) ||
        !S_ISDIR(held.st_mode) || !S_ISDIR(named.st_mode) || held.st_dev != named.st_dev ||
        held.st_ino != named.st_ino || held.st_birthtimespec.tv_sec != named.st_birthtimespec.tv_sec ||
        held.st_birthtimespec.tv_nsec != named.st_birthtimespec.tv_nsec) { okay = false; break; }
    if (!(held.st_mode & S_IXOTH) && (!(held.st_mode & S_IXUSR) ||
        !lc_host_worktree_user_path(approval, expected) ||
        !lc_host_access_pin_node(access, current, expected, true))) { okay = false; break; }
  }
  if (current >= 0 && close(current)) { access->unknown = true; okay = false; }
  return okay;
}

static inline bool lc_host_worktree_access_destination(const lc_host_approval *approval,
    const lc_host_worktree_paths *paths, int parent, int destination, char path[PATH_MAX], struct stat *held) {
  int length = snprintf(path, PATH_MAX, "%s/%s", paths->parent, paths->destination_leaf);
  struct stat named; char actual[PATH_MAX];
  return length > 0 && length < PATH_MAX && lc_host_absolute(path) && lc_host_worktree_user_path(approval, path) &&
    !fstat(destination, held) && S_ISDIR(held->st_mode) && held->st_uid == approval->actor &&
    (held->st_mode & 07777) == 0700 && held->st_birthtimespec.tv_sec >= 0 &&
    held->st_birthtimespec.tv_nsec >= 0 && held->st_birthtimespec.tv_nsec < 1000000000 &&
    !fstatat(parent, paths->destination_leaf, &named, AT_SYMLINK_NOFOLLOW) && S_ISDIR(named.st_mode) &&
    held->st_dev == named.st_dev && held->st_ino == named.st_ino &&
    held->st_birthtimespec.tv_sec == named.st_birthtimespec.tv_sec &&
    held->st_birthtimespec.tv_nsec == named.st_birthtimespec.tv_nsec &&
    !fcntl(destination, F_GETPATH, actual) && !strcmp(path, actual);
}

static inline bool lc_host_worktree_access_empty(lc_host_access *access, int destination) {
  DIR *entries = lc_host_directory_stream(destination);
  if (!entries) { access->unknown = true; return false; }
  bool empty = true;
  for (;;) {
    errno = 0; struct dirent *entry = readdir(entries);
    if (!entry) { if (errno) empty = false; break; }
    if (strcmp(entry->d_name, ".") && strcmp(entry->d_name, "..")) { empty = false; break; }
  }
  if (closedir(entries)) { access->unknown = true; return false; }
  return empty;
}

/* The caller owns a prepared paired record and the original generated child
 * descriptor. This only journals baselines and retains descriptor pins. It
 * grants no access, creates no directory, and does not establish who created
 * that child. Activation requires a separate durable creation proof. */
static inline bool lc_host_worktree_access_collect(int state, const lc_host_approval *approval,
    const lc_host_worktree_record *prepared, const lc_host_worktree_originals *originals,
    int destination, lc_host_worktree_access *owner) {
  if (owner->owns_journal || owner->closed || owner->access.unknown || &lc_writer_host_worktree_resource == NULL) return false;
  char name[96], temporary[112]; const lc_host_worktree_writer_binding *writers = &prepared->writers;
  lc_host_worktree_record_name(writers->workspace.capability_sha256, name);
  snprintf(temporary, sizeof(temporary), "%s.next", name);
  struct stat pending; lc_host_worktree_record persisted;
  lc_host_worktree_paths paths; char child[PATH_MAX]; struct stat child_identity;
  if (!fstatat(state, temporary, &pending, AT_SYMLINK_NOFOLLOW) || errno != ENOENT ||
      !lc_host_worktree_record_read(state, name, &persisted, true) ||
      memcmp(prepared, &persisted, sizeof(*prepared)) || prepared->phase != LC_WORKTREE_WRITERS_PREPARED ||
      !lc_host_worktree_record_current(state, approval, prepared) ||
      !lc_host_worktree_original_paths(approval, prepared, originals, &paths) ||
      !lc_writer_host_worktree_resource(originals->source, originals->source_fence, originals->namespace,
        originals->common, originals->common_fence, originals->parent, writers, LC_HOST_WORKTREE_WRITER_ASSERT) ||
      !lc_host_worktree_access_destination(approval, &paths, originals->parent, destination, child, &child_identity) ||
      !lc_host_worktree_access_empty(&owner->access, destination)) return false;
  struct passwd actor, *found = NULL; char buffer[16384];
  if (getpwuid_r(approval->actor, &actor, buffer, sizeof(buffer), &found) || !found || actor.pw_uid != approval->actor)
    return false;

  snprintf(owner->journal_name, sizeof(owner->journal_name), "%s.access", name);
  int journal = openat(state, owner->journal_name, O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
  if (journal < 0) return false;
  lc_host_access *access = &owner->access;
  owner->owns_journal = true;
  owner->record = persisted;
  access->journal = journal; access->worktree_epoch = true;
  access->actor = approval->actor; access->actor_gid = actor.pw_gid; access->principal = owner->record.principal;
  access->binding = &owner->record.writers.workspace; access->boot = owner->record.boot; access->generation = owner->record.generation;
  access->command_ids = owner->command_ids; access->root_device = (uint64_t)child_identity.st_dev;
  memcpy(owner->command_ids[0], owner->record.writers.operation_sha256, sizeof(owner->command_ids[0]));
  if (!lc_host_sync(state) || !lc_host_worktree_state_current(state)) { access->unknown = true; return false; }
  static const char domain[] = "LegionCode/native-host/worktree-acl-baseline/v1";
  unsigned char identity[28], epoch[32]; CC_SHA256_CTX hash;
  lc_put64(identity, (uint64_t)child_identity.st_dev);
  lc_put64(identity + 8, (uint64_t)child_identity.st_ino);
  lc_put64(identity + 16, (uint64_t)child_identity.st_birthtimespec.tv_sec);
  lc_put32(identity + 24, (uint32_t)child_identity.st_birthtimespec.tv_nsec);
  bool hashed = CC_SHA256_Init(&hash) && CC_SHA256_Update(&hash, domain, sizeof(domain)) &&
    CC_SHA256_Update(&hash, prepared->digest, sizeof(prepared->digest)) &&
    CC_SHA256_Update(&hash, identity, sizeof(identity)) && CC_SHA256_Final(epoch, &hash);
  bool collected = hashed && lc_host_access_begin(access, 1, epoch) &&
    lc_host_worktree_access_ancestors(access, approval, originals->source, paths.source) &&
    lc_host_access_pin_node(access, originals->source, paths.source, true) &&
    lc_host_worktree_access_ancestors(access, approval, originals->common, paths.common) &&
    lc_host_access_pin_node(access, originals->common, paths.common, true) &&
    lc_host_worktree_access_ancestors(access, approval, destination, child) &&
    lc_host_access_pin_node(access, destination, child, false);
  struct stat current_child;
  if (!collected || !lc_host_worktree_access_destination(approval, &paths, originals->parent, destination, child, &current_child) ||
      !lc_host_access_same_identity(&child_identity, &current_child) || !lc_host_worktree_access_empty(access, destination)) return false;
  for (size_t i = 0; i < access->count; i++) {
    const lc_host_access_pin *pin = &access->pins[i];
    if (!lc_host_access_pin_identity(pin) || !lc_host_access_pin_named(access, pin) || !lc_host_access_pin_acl(pin)) return false;
  }
  return true;
}

/* Close only this provably unexposed epoch. The common validator compares the
 * whole journal against its original pins, then verifies the durable closure
 * footer on a later tick. This is never proof of child or writer closure. */
static inline lc_host_access_validation lc_host_worktree_access_close_unexposed(int state,
    lc_host_worktree_access *owner) {
  lc_host_access *access = &owner->access;
  if (owner->closed) return LC_HOST_ACCESS_VALID;
  if (!owner->owns_journal || !access->worktree_epoch || access->registered || access->unknown) return LC_HOST_ACCESS_INVALID;
  struct stat held, named;
  if (!lc_host_worktree_state_current(state) ||
      fstat(access->journal, &held) || fstatat(state, owner->journal_name, &named, AT_SYMLINK_NOFOLLOW) ||
      !S_ISREG(named.st_mode) || !lc_host_access_same_identity(&held, &named)) {
    access->unknown = true; return LC_HOST_ACCESS_INVALID;
  }
  for (size_t i = 0; i < access->count; i++) {
    if (access->pins[i].grant_attempted) return LC_HOST_ACCESS_INVALID;
  }
  lc_host_access_validation proof = lc_host_access_validate(access);
  if (proof != LC_HOST_ACCESS_VALID) return proof;
  if (access->count) return lc_host_access_restore(access, -1, false) ? LC_HOST_ACCESS_PENDING : LC_HOST_ACCESS_INVALID;
  int original = access->journal; access->journal = -1;
  if (close(original)) { access->unknown = true; return LC_HOST_ACCESS_INVALID; }
  owner->closed = true;
  return LC_HOST_ACCESS_VALID;
}
#endif
