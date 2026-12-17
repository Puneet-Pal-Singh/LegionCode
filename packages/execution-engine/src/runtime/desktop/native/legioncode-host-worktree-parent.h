#ifndef LEGIONCODE_HOST_WORKTREE_PARENT_H
#define LEGIONCODE_HOST_WORKTREE_PARENT_H
#include "legioncode-host-approval.h"
#include "legioncode-host-wire.h"

#define LC_HOST_WORKTREE_CONTEXT_FIELDS "operationId", "actorUid", "workspaceId", "grantedAt", "grantGeneration", \
  "repositoryIdentity", "sourceDevice", "sourceInode", "sourceBirthtimeNs", "baseCommitSha", \
  "parentDevice", "parentInode", "parentBirthtimeNs"

static inline bool lc_host_worktree_number(const char *value, uint64_t *out) {
  if (!value[0] || (value[0] == '0' && value[1])) return false;
  uint64_t number = 0;
  for (const char *digit = value; *digit; ++digit) {
    if (*digit < '0' || *digit > '9' || number > (UINT64_MAX - (unsigned)(*digit - '0')) / 10) return false;
    number = number * 10 + (unsigned)(*digit - '0');
  }
  *out = number;
  return true;
}

static inline int lc_host_worktree_original(xpc_object_t request, const char *key) {
  xpc_object_t value = xpc_dictionary_get_value(request, key);
  return value && xpc_get_type(value) == XPC_TYPE_FD ? xpc_fd_dup(value) : -1;
}

static inline bool lc_host_worktree_directory(int fd, uid_t actor, uint64_t device, uint64_t inode,
    uint64_t birth, char path[PATH_MAX]) {
  struct stat held, named;
  return !fstat(fd, &held) && S_ISDIR(held.st_mode) && held.st_uid == actor &&
    (uint64_t)held.st_dev == device && (uint64_t)held.st_ino == inode &&
    held.st_birthtimespec.tv_sec >= 0 && held.st_birthtimespec.tv_nsec >= 0 &&
    held.st_birthtimespec.tv_nsec < 1000000000 &&
    (uint64_t)held.st_birthtimespec.tv_sec == birth / 1000000000 &&
    (uint64_t)held.st_birthtimespec.tv_nsec == birth % 1000000000 &&
    !fcntl(fd, F_GETPATH, path) && lc_host_absolute(path) && !lstat(path, &named) &&
    S_ISDIR(named.st_mode) && named.st_uid == actor && held.st_dev == named.st_dev &&
    held.st_ino == named.st_ino && held.st_birthtimespec.tv_sec == named.st_birthtimespec.tv_sec &&
    held.st_birthtimespec.tv_nsec == named.st_birthtimespec.tv_nsec;
}

static inline bool lc_host_worktree_user_path(const lc_host_approval *approval, const char *path) {
  if (lc_host_beneath(LC_HOST_STATE, path) || lc_host_beneath(LC_HOST_WORK, path) ||
      lc_host_beneath(approval->bundle, path)) return false;
  for (CFIndex i = 0; i < CFArrayGetCount(approval->protected_roots); ++i) {
    char protected[PATH_MAX];
    if (!lc_host_text(CFArrayGetValueAtIndex(approval->protected_roots, i), protected, sizeof(protected)) ||
        lc_host_beneath(protected, path)) return false;
  }
  return true;
}

/* Consume an actual descriptor loan from the authenticated bridge. No UID,
 * writer, ACL, admission or release authority is created by this observation. */
static inline xpc_object_t lc_host_observe_worktree_parent(const lc_host_approval *approval, xpc_object_t request) {
  enum {
    VERSION, OPERATION, GENERATION, POLICY, POLICY_GENERATION, OPERATION_ID, ACTOR, WORKSPACE,
    GRANTED_AT, GRANT_GENERATION, REPOSITORY, ROOT_DEVICE, ROOT_INODE, ROOT_BIRTH, BASE,
    PARENT_DEVICE, PARENT_INODE, PARENT_BIRTH, PARENT_FD, SOURCE_FD,
  };
  static const char *const keys[] = {
    "version", "operation", "generation", "policy", "policyGeneration", LC_HOST_WORKTREE_CONTEXT_FIELDS, "parentFd", "sourceFd",
  };
  static const char domain[] = "LegionCode/observe-worktree-parent/v1";
  if (!lc_host_fields(request, keys, sizeof(keys) / sizeof(keys[0])))
    return lc_host_reply("unavailable", "invalidRequest");
  char fields[PARENT_FD][2049];
  CC_SHA256_CTX hash; CC_SHA256_Init(&hash); CC_SHA256_Update(&hash, domain, sizeof(domain));
  for (size_t i = 0; i < PARENT_FD; ++i) {
    size_t limit = i == REPOSITORY ? sizeof(fields[i]) : 257;
    if (!lc_host_get(request, keys[i], fields[i], limit) || strchr(fields[i], '\n') || strchr(fields[i], '\r'))
      return lc_host_reply("unavailable", "invalidRequest");
    CC_SHA256_Update(&hash, fields[i], (CC_LONG)strlen(fields[i]) + 1);
  }
  unsigned char operation[16], base[32], digest[32];
  uint64_t actor, grant_generation, root_dev, root_ino, root_birth, parent_dev, parent_ino, parent_birth;
  size_t sha_bytes = strlen(fields[BASE]) == 40 ? 20 : 32;
  if (strcmp(fields[VERSION], "1") || strcmp(fields[OPERATION], "observeWorktreeParent") ||
      strcmp(fields[GENERATION], approval->generation) || strcmp(fields[POLICY], approval->policy) ||
      strcmp(fields[POLICY_GENERATION], approval->policy_generation) || !lc_host_unhex(fields[OPERATION_ID], operation, 16) ||
      !lc_host_nonzero(operation, 16) || !lc_host_unhex(fields[BASE], base, sha_bytes) || !lc_host_nonzero(base, sha_bytes) ||
      !lc_host_worktree_number(fields[ACTOR], &actor) || actor != approval->actor ||
      !lc_host_worktree_number(fields[GRANT_GENERATION], &grant_generation) || grant_generation > 9007199254740991ULL ||
      !lc_host_worktree_number(fields[ROOT_DEVICE], &root_dev) || !lc_host_worktree_number(fields[ROOT_INODE], &root_ino) || !root_ino ||
      !lc_host_worktree_number(fields[ROOT_BIRTH], &root_birth) ||
      !lc_host_worktree_number(fields[PARENT_DEVICE], &parent_dev) || !lc_host_worktree_number(fields[PARENT_INODE], &parent_ino) || !parent_ino ||
      !lc_host_worktree_number(fields[PARENT_BIRTH], &parent_birth) || (root_dev == parent_dev && root_ino == parent_ino))
    return lc_host_reply("unavailable", "invalidRequest");

  int parent = lc_host_worktree_original(request, keys[PARENT_FD]);
  int source = lc_host_worktree_original(request, keys[SOURCE_FD]);
  char parent_path[PATH_MAX], source_path[PATH_MAX], destination[80];
  struct stat candidate;
  bool okay = parent >= 0 && source >= 0 &&
    lc_host_worktree_directory(parent, approval->actor, parent_dev, parent_ino, parent_birth, parent_path) &&
    lc_host_worktree_directory(source, approval->actor, root_dev, root_ino, root_birth, source_path) &&
    !lc_host_beneath(source_path, parent_path) &&
    lc_host_worktree_user_path(approval, parent_path) && lc_host_worktree_user_path(approval, source_path);
  if (okay) {
    int length = snprintf(destination, sizeof(destination), "legioncode-worktree-%s", fields[OPERATION_ID]);
    okay = length > 0 && length < (int)sizeof(destination) &&
      fstatat(parent, destination, &candidate, AT_SYMLINK_NOFOLLOW) && errno == ENOENT;
  }
  bool parent_closed = parent < 0 || !close(parent);
  bool source_closed = source < 0 || !close(source);
  if (!parent_closed || !source_closed) return lc_host_reply("unknown", "worktreeParentLoanUnconfirmed");
  if (!okay) return lc_host_reply("unavailable", "worktreeParentUnavailable");
  CC_SHA256_Final(digest, &hash);
  char hex[65]; lc_host_hex(digest, 32, hex, sizeof(hex));
  xpc_object_t reply = lc_host_reply("parentIdentityObserved", "okay");
  lc_host_put(reply, "generation", approval->generation);
  lc_host_put(reply, "observationSHA256", hex);
  return reply;
}
#endif
