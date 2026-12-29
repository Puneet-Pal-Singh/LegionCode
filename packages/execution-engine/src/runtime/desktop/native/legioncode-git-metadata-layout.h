#ifndef LEGIONCODE_GIT_METADATA_LAYOUT_H
#define LEGIONCODE_GIT_METADATA_LAYOUT_H

#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

/* Runtime-private Git layout resolution. Ordinary file tools never call this
 * walker: Git's bounded gitdir/commondir records may legitimately contain '..'.
 * All components are opened without following symlinks. These retained native
 * handles support identity checks/cleanup, not atomic namespace binding for Git.
 */
#define LC_GIT_METADATA_PATH_BYTES 500U
#define METADATA_ID_BYTES 512U
struct git_metadata {
  int directory, common;
  int linked;
  struct stat root_stat, gitfile_stat, directory_stat, common_stat;
  char directory_path[LC_GIT_METADATA_PATH_BYTES + 1], common_path[LC_GIT_METADATA_PATH_BYTES + 1];
  char backlink_path[LC_GIT_METADATA_PATH_BYTES + 1], identity[METADATA_ID_BYTES + 1];
};
static inline int metadata_close(struct git_metadata *metadata) {
  int error = 0;
  if (metadata->common >= 0 && close(metadata->common)) error = -1;
  if (metadata->directory >= 0 && close(metadata->directory)) error = -1;
  metadata->common = metadata->directory = -1;
  return error;
}
static inline int metadata_same(const struct stat *a, const struct stat *b) {
  return a->st_dev == b->st_dev && a->st_ino == b->st_ino;
}
static inline int metadata_path(int fd, char *output) {
#if defined(__APPLE__)
  char path[1024];
  if (fcntl(fd, F_GETPATH, path) || path[0] != '/' || strlen(path) > LC_GIT_METADATA_PATH_BYTES) return -1;
  strcpy(output, path); return 0;
#else
  (void)fd; (void)output; return -1;
#endif
}
static inline int metadata_open_directory(int base, const char *path) {
  size_t length = strlen(path);
  if (!length || length > LC_GIT_METADATA_PATH_BYTES || strchr(path, '\\')) return -1;
  int current = path[0] == '/' ? open("/", O_RDONLY | O_DIRECTORY | O_NOFOLLOW) : dup(base);
  if (current < 0) return -1;
  char copy[LC_GIT_METADATA_PATH_BYTES + 1]; strcpy(copy, path);
  char *part = copy + (path[0] == '/');
  while (*part) {
    char *slash = strchr(part, '/'); if (slash) *slash = 0;
    if (!*part) { close(current); return -1; }
    int next = openat(current, part, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
    if (next < 0) { close(current); return -1; }
    if (close(current)) { close(next); return -1; }
    current = next; if (!slash) break; part = slash + 1;
  }
  return current;
}
static inline int metadata_open_file(int base, const char *path) {
  size_t length = strlen(path);
  if (!length || length > LC_GIT_METADATA_PATH_BYTES || strchr(path, '\\')) return -1;
  char copy[LC_GIT_METADATA_PATH_BYTES + 1]; strcpy(copy, path);
  char *name = strrchr(copy, '/'); int directory;
  if (name) {
    *name++ = 0;
    directory = metadata_open_directory(base, *copy ? copy : "/");
  } else { name = copy; directory = dup(base); }
  if (directory < 0 || !*name || !strcmp(name, ".") || !strcmp(name, "..")) {
    if (directory >= 0) close(directory);
    return -1;
  }
  int fd = openat(directory, name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  if (close(directory)) { if (fd >= 0) close(fd); return -1; }
  return fd;
}
static inline int same_stat(const struct stat *a, const struct stat *b) {
#if defined(__APPLE__)
  return a->st_dev == b->st_dev && a->st_ino == b->st_ino && a->st_size == b->st_size &&
    a->st_mode == b->st_mode && a->st_nlink == b->st_nlink &&
    a->st_mtimespec.tv_sec == b->st_mtimespec.tv_sec && a->st_mtimespec.tv_nsec == b->st_mtimespec.tv_nsec &&
    a->st_ctimespec.tv_sec == b->st_ctimespec.tv_sec && a->st_ctimespec.tv_nsec == b->st_ctimespec.tv_nsec;
#else
  return a->st_dev == b->st_dev && a->st_ino == b->st_ino && a->st_size == b->st_size &&
    a->st_mode == b->st_mode && a->st_nlink == b->st_nlink &&
    a->st_mtim.tv_sec == b->st_mtim.tv_sec && a->st_mtim.tv_nsec == b->st_mtim.tv_nsec &&
    a->st_ctim.tv_sec == b->st_ctim.tv_sec && a->st_ctim.tv_nsec == b->st_ctim.tv_nsec;
#endif
}
static inline int read_exact_until_stopped(int fd, void *bytes, size_t remaining,
                                      const volatile sig_atomic_t *stopped) {
  unsigned char *cursor = bytes;
  while (remaining) {
    if (*stopped) return -1;
    ssize_t count = read(fd, cursor, remaining);
    if (count < 0 && errno == EINTR) continue;
    if (count <= 0) return -1;
    cursor += count;
    remaining -= (size_t)count;
  }
  return 0;
}
static inline int metadata_record(int directory, const char *name, const char *prefix, char *value, struct stat *identity,
                                  const volatile sig_atomic_t *stopped) {
  int fd = openat(directory, name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  if (fd < 0) return -1;
  char bytes[LC_GIT_METADATA_PATH_BYTES + 16]; struct stat after; int result = -1;
  if (fstat(fd, identity) || !S_ISREG(identity->st_mode) || identity->st_nlink != 1 ||
      identity->st_size <= 0 || (uint64_t)identity->st_size >= sizeof(bytes)) goto done;
  size_t length = (size_t)identity->st_size;
  if (read_exact_until_stopped(fd, bytes, length, stopped) || fstat(fd, &after) || !same_stat(identity, &after) || memchr(bytes, 0, length)) goto done;
  if (length && bytes[length - 1] == '\n') length--;
  if (length && bytes[length - 1] == '\r') length--;
  bytes[length] = 0;
  size_t prefix_length = strlen(prefix);
  if (length <= prefix_length || strncmp(bytes, prefix, prefix_length) ||
      strchr(bytes, '\n') || strchr(bytes, '\r') || length - prefix_length > LC_GIT_METADATA_PATH_BYTES) goto done;
  strcpy(value, bytes + prefix_length); result = 0;
done:
  if (close(fd)) result = -1;
  return result;
}
static inline int metadata_append_identity(char *output, size_t capacity, const struct stat *value) {
  uintmax_t seconds = 0, nanoseconds = 0;
#if defined(__APPLE__)
  seconds = (uintmax_t)value->st_birthtimespec.tv_sec;
  nanoseconds = (uintmax_t)value->st_birthtimespec.tv_nsec;
#endif
  size_t used = strlen(output);
  int length = snprintf(output + used, capacity - used, ":%jx:%jx:%jx:%jx",
    (uintmax_t)value->st_dev, (uintmax_t)value->st_ino, seconds, nanoseconds);
  return length < 0 || (size_t)length >= capacity - used ? -1 : 0;
}
static inline int resolve_git_metadata(int root_fd, struct git_metadata *metadata,
                                       const volatile sig_atomic_t *stopped) {
  memset(metadata, 0, sizeof(*metadata)); metadata->directory = metadata->common = -1;
  if (fstat(root_fd, &metadata->root_stat) || !S_ISDIR(metadata->root_stat.st_mode) ||
      fstatat(root_fd, ".git", &metadata->gitfile_stat, AT_SYMLINK_NOFOLLOW)) return -1;
  if (S_ISDIR(metadata->gitfile_stat.st_mode)) {
    metadata->directory = openat(root_fd, ".git", O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
    if (metadata->directory < 0 || fstat(metadata->directory, &metadata->directory_stat) ||
        !metadata_same(&metadata->gitfile_stat, &metadata->directory_stat)) goto failed;
    struct stat unexpected;
    if (!fstatat(metadata->directory, "commondir", &unexpected, AT_SYMLINK_NOFOLLOW) || errno != ENOENT) goto failed;
    metadata->common = dup(metadata->directory);
    metadata->common_stat = metadata->directory_stat;
    if (metadata->common < 0) goto failed;
    strcpy(metadata->identity, "gitdir-v1");
    if (metadata_append_identity(metadata->identity, sizeof(metadata->identity), &metadata->root_stat) ||
        metadata_append_identity(metadata->identity, sizeof(metadata->identity), &metadata->directory_stat)) goto failed;
    /* I and ordinary T remain available on Linux; G needs real native paths. */
    (void)metadata_path(metadata->directory, metadata->directory_path);
    strcpy(metadata->common_path, metadata->directory_path);
    return 0;
  }
  if (!S_ISREG(metadata->gitfile_stat.st_mode)) goto failed;
  metadata->linked = 1;
  char target[LC_GIT_METADATA_PATH_BYTES + 1], common[LC_GIT_METADATA_PATH_BYTES + 1], backlink[LC_GIT_METADATA_PATH_BYTES + 1];
  struct stat gitfile, common_record, backlink_record, backlink_stat, worktrees_stat, parent_stat;
  if (metadata_record(root_fd, ".git", "gitdir: ", target, &gitfile, stopped) ||
      !same_stat(&gitfile, &metadata->gitfile_stat)) goto failed;
  metadata->directory = metadata_open_directory(root_fd, target);
  if (metadata->directory < 0 || fstat(metadata->directory, &metadata->directory_stat) ||
      metadata_record(metadata->directory, "commondir", "", common, &common_record, stopped)) goto failed;
  metadata->common = metadata_open_directory(metadata->directory, common);
  if (metadata->common < 0 || fstat(metadata->common, &metadata->common_stat) ||
      metadata_record(metadata->directory, "gitdir", "", backlink, &backlink_record, stopped)) goto failed;
  int backlink_fd = metadata_open_file(metadata->directory, backlink);
  if (backlink_fd < 0) goto failed;
  int bad = fstat(backlink_fd, &backlink_stat) || !same_stat(&backlink_stat, &gitfile) ||
    metadata_path(backlink_fd, metadata->backlink_path);
  if (close(backlink_fd)) bad = 1;
  if (bad) goto failed;
  int worktrees = openat(metadata->common, "worktrees", O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
  int parent = openat(metadata->directory, "..", O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
  bad = worktrees < 0 || parent < 0 || fstat(worktrees, &worktrees_stat) || fstat(parent, &parent_stat) ||
    !metadata_same(&worktrees_stat, &parent_stat);
  if (worktrees >= 0 && close(worktrees)) bad = 1;
  if (parent >= 0 && close(parent)) bad = 1;
  if (bad || metadata_path(metadata->directory, metadata->directory_path) ||
      metadata_path(metadata->common, metadata->common_path)) goto failed;
  strcpy(metadata->identity, "gitdir-v2");
  if (metadata_append_identity(metadata->identity, sizeof(metadata->identity), &metadata->root_stat) ||
      metadata_append_identity(metadata->identity, sizeof(metadata->identity), &gitfile) ||
      metadata_append_identity(metadata->identity, sizeof(metadata->identity), &metadata->directory_stat) ||
      metadata_append_identity(metadata->identity, sizeof(metadata->identity), &metadata->common_stat)) goto failed;
  return 0;
failed:
  (void)metadata_close(metadata); return -1;
}
#endif
