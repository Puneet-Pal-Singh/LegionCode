#ifndef LEGIONCODE_HOST_WORKTREE_WRITERS_H
#define LEGIONCODE_HOST_WORKTREE_WRITERS_H
#include "legioncode-child-intent.h"
#include "legioncode-host-worktree-parent.h"

#define LC_HOST_WORKTREE_WRITER_RIGHTS "workspaceFenceFd", "workspaceNamespaceFd", "commonDirectoryFd", "commonFenceFd"
typedef enum { LC_WORKTREE_WRITERS_INVALID, LC_WORKTREE_WRITERS_OBSERVED, LC_WORKTREE_WRITERS_UNKNOWN } lc_worktree_writer_observation;

/* Inspect the actual lease/header supplied by the authenticated loan. A named
 * inode and H record do not manufacture OFD ownership. Never lock here. */
static inline bool lc_host_worktree_writer_header(int fd, int directory, const struct stat *root,
    const struct stat *file, const struct stat *space, uid_t actor, lc_writer_fence_kind kind) {
  lc_child_intent header;
  return lc_writer_named_fence(fd, directory, root, file, actor, kind) &&
    lc_io(fd, header.bytes, sizeof(header.bytes), 0, false) && lc_record_valid(&header, 1) && header.bytes[8] == 'H' &&
    lc_get64(header.bytes + 24) == (uint64_t)root->st_dev && lc_get64(header.bytes + 32) == (uint64_t)root->st_ino &&
    lc_get64(header.bytes + 40) == (uint64_t)space->st_dev && lc_get64(header.bytes + 48) == (uint64_t)space->st_ino &&
    lc_get64(header.bytes + 56) == (uint64_t)file->st_dev && lc_get64(header.bytes + 64) == (uint64_t)file->st_ino;
}

static inline bool lc_host_worktree_hash_writer_stat(CC_SHA256_CTX *hash, const struct stat *st) {
  char value[64];
  int length = snprintf(value, sizeof(value), "%llu:%llu", (unsigned long long)(uint64_t)st->st_dev,
    (unsigned long long)(uint64_t)st->st_ino);
  return length > 0 && length < (int)sizeof(value) && CC_SHA256_Update(hash, value, (CC_LONG)length + 1);
}

/* Original source, two named writer loans and one manifest namespace. This
 * observation only reads H and identity. It never appends a WAL obligation. */
static inline lc_worktree_writer_observation lc_host_observe_worktree_writers(const lc_host_approval *approval,
    xpc_object_t request, const char join[65], char receipt[65]) {
  enum { SOURCE, WORKSPACE_FENCE, NAMESPACE, COMMON, COMMON_FENCE, RIGHT_COUNT };
  static const char *const rights[] = { "sourceFd", LC_HOST_WORKTREE_WRITER_RIGHTS };
  char expected_common[PATH_MAX], common_path[PATH_MAX], namespace_path[PATH_MAX], metadata[65];
  unsigned char metadata_digest[32];
  if (!lc_host_get(request, "metadataSHA256", metadata, sizeof(metadata)) ||
      !lc_host_unhex(metadata, metadata_digest, sizeof(metadata_digest)) || !lc_host_nonzero(metadata_digest, sizeof(metadata_digest)) ||
      !lc_host_get(request, "commonDirectory", expected_common, sizeof(expected_common))) return LC_WORKTREE_WRITERS_INVALID;
  struct stat stat[RIGHT_COUNT], named;
  int descriptors[RIGHT_COUNT];
  bool okay = true;
  for (size_t i = 0; i < RIGHT_COUNT; i++) {
    descriptors[i] = lc_host_worktree_original(request, rights[i]);
    if (descriptors[i] < 0 || fstat(descriptors[i], &stat[i]) || stat[i].st_uid != approval->actor) okay = false;
  }
  if (okay) {
    const struct stat *root = &stat[SOURCE], *space = &stat[NAMESPACE], *common = &stat[COMMON];
    okay = S_ISDIR(root->st_mode) && S_ISDIR(space->st_mode) && (space->st_mode & 0777) == 0700 &&
      (uint64_t)space->st_dev == approval->writer_namespace.device && (uint64_t)space->st_ino == approval->writer_namespace.inode &&
      !fcntl(descriptors[NAMESPACE], F_GETPATH, namespace_path) && !strcmp(namespace_path, approval->writer_namespace_path) &&
      lc_host_absolute(namespace_path) && !lstat(namespace_path, &named) && S_ISDIR(named.st_mode) &&
      named.st_dev == space->st_dev && named.st_ino == space->st_ino &&
      S_ISDIR(common->st_mode) && (common->st_dev != root->st_dev || common->st_ino != root->st_ino) &&
      !fcntl(descriptors[COMMON], F_GETPATH, common_path) && !strcmp(common_path, expected_common) &&
      lc_host_absolute(common_path) && !lstat(common_path, &named) && S_ISDIR(named.st_mode) &&
      named.st_dev == common->st_dev && named.st_ino == common->st_ino && lc_host_worktree_user_path(approval, common_path) &&
      (stat[WORKSPACE_FENCE].st_dev != stat[COMMON_FENCE].st_dev ||
       stat[WORKSPACE_FENCE].st_ino != stat[COMMON_FENCE].st_ino) &&
      lc_host_worktree_writer_header(descriptors[WORKSPACE_FENCE], descriptors[NAMESPACE], root, &stat[WORKSPACE_FENCE],
        space, approval->actor, LC_WRITER_WORKSPACE) &&
      lc_host_worktree_writer_header(descriptors[COMMON_FENCE], descriptors[NAMESPACE], common, &stat[COMMON_FENCE],
        space, approval->actor, LC_WRITER_GIT_COMMON);
  }
  bool closed = true;
  for (size_t i = 0; i < RIGHT_COUNT; i++) if (descriptors[i] >= 0 && close(descriptors[i])) closed = false;
  if (!closed) return LC_WORKTREE_WRITERS_UNKNOWN;
  if (!okay) return LC_WORKTREE_WRITERS_INVALID;
  static const char domain[] = "LegionCode/worktree-writer-observation/v1";
  unsigned char digest[32]; CC_SHA256_CTX hash;
  CC_SHA256_Init(&hash); CC_SHA256_Update(&hash, domain, sizeof(domain));
  CC_SHA256_Update(&hash, join, 65); CC_SHA256_Update(&hash, metadata, 65);
  for (size_t i = WORKSPACE_FENCE; i < RIGHT_COUNT; i++)
    if (!lc_host_worktree_hash_writer_stat(&hash, &stat[i])) return LC_WORKTREE_WRITERS_INVALID;
  CC_SHA256_Final(digest, &hash); lc_host_hex(digest, 32, receipt, 65);
  return LC_WORKTREE_WRITERS_OBSERVED;
}
#endif
