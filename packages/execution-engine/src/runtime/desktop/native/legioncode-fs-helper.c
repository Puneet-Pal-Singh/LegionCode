#if defined(__APPLE__) && !defined(_DARWIN_C_SOURCE)
#define _DARWIN_C_SOURCE
#endif
#define _POSIX_C_SOURCE 200809L
#include <sys/types.h>
#include <sys/stat.h>
#include <fcntl.h>
#include <dirent.h>
#include <inttypes.h>
#include <unistd.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <errno.h>
#include "legioncode-child-intent.h"
#include "legioncode-git-metadata-layout.h"

/* LCFM/1, no arguments: trusted root directory object is inherited at FD 3.
 * LCFM/2 is private T only: FD7 is the held common Git directory and FD8
 * its original fence. Both fences remain open until this process exits.
 * OPEN: "LCFM", byte 1, byte 'R' (read), 'M' (mutate), or 'D' (directory), u32be path length, path.
 * B reads up to 32 sources with the same I response as R. After each
 * response, send the next path length and path, or zero to finish.
 * W suffix: u32be line offset, line limit and byte column on the first line.
 * W response: 'W', byte exists, u32be total lines, byte partial line, u32be length, bytes.
 * INSPECTED: 'I', byte exists, u32be source length, source bytes. R then exits.
 * M continues: STAGE 'S', u32be next length, next bytes; STAGED response 'S'.
 * COMMIT 'C'; COMMITTED response 'C' only after directory sync.
 * D request suffix: u32be limit (1..200), u32be version length + ASCII version,
 * u32be after-name length + UTF-8 name (both empty for the first page).
 * D response: 'D', byte truncated, u32be version length + version, u32be count,
 * then count entries: byte kind ('f','d','l','o'), u32be name length + name,
 * u64be own-object size, u32be ordinary permission mode. No symlink targets.
 * Pages are <=64 KiB; scans are <=100000 physical records. Root is explicit '.'.
 * ERROR 'E', byte code, u32be message length <=1024, message (no file contents).
 * Codes: 1 invalid input, 2 conflict, 3 I/O/uncertain commit, 4 cancelled,
 * 5 unsupported target. The runtime owns identity, policy, approval, lease,
 * capture and lifecycle. This helper owns bounded FD-relative filesystem I/O.
 * renameat is an atomic directory-entry replacement, not external-writer CAS.
 */
#define MAX_CONTENT (4U * 1024U * 1024U)
#define MAX_PATH_BYTES 500U
#define COMMON_GIT_DIRECTORY_FD 7
#define COMMON_GIT_LEASE_FD 8
static volatile sig_atomic_t stopped = 0;
static int parent_fd = -1, staged_fd = -1;
static char requested_path[MAX_PATH_BYTES + 1], temporary[96] = {0};
static unsigned char *staged_content = NULL;
static uint32_t staged_length = 0;
static struct stat staged_stat;

static void on_stop(int sig) { (void)sig; stopped = 1; }
static int read_exact(int fd, void *buf, size_t length) {
  return read_exact_until_stopped(fd, buf, length, &stopped);
}
static int write_exact(int fd, const void *buf, size_t length) {
  const unsigned char *cursor = buf;
  while (length) {
    ssize_t sent = write(fd, cursor, length);
    if (sent < 0 && errno == EINTR) continue;
    if (sent <= 0) return -1;
    cursor += sent; length -= (size_t)sent;
  }
  return 0;
}
static int read_u32(uint32_t *value) {
  unsigned char bytes[4];
  if (read_exact(0, bytes, 4)) return -1;
  *value = ((uint32_t)bytes[0] << 24) | ((uint32_t)bytes[1] << 16) |
    ((uint32_t)bytes[2] << 8) | bytes[3];
  return 0;
}
static int write_u32(uint32_t value) {
  unsigned char bytes[4] = {(unsigned char)(value >> 24), (unsigned char)(value >> 16),
    (unsigned char)(value >> 8), (unsigned char)value};
  return write_exact(1, bytes, 4);
}
static int fail(unsigned char code, const char *message) {
  unsigned char prefix[2] = {'E', code};
  size_t size = strlen(message); if (size > 1024) size = 1024;
  (void)write_exact(1, prefix, 2); (void)write_u32((uint32_t)size);
  (void)write_exact(1, message, size); return 1;
}
static int cancelled(void) { return fail(4, "Native filesystem operation cancelled before commit"); }
static int open_parent(const char *path, char *name) {
  struct stat root; char copy[MAX_PATH_BYTES + 1];
  if (fstat(3, &root) || !S_ISDIR(root.st_mode)) return -1;
  memcpy(copy, path, strlen(path) + 1);
  int fd = dup(3); if (fd < 0) return -1;
  char *part = copy;
  for (;;) {
    char *slash = strchr(part, '/'); if (slash) *slash = 0;
    if (!*part || !strcmp(part, ".") || !strcmp(part, "..") || !strcasecmp(part, ".git") ||
        !strncasecmp(part, ".legioncode-edit-", 17) || strchr(part, '\\')) { close(fd); return -1; }
    if (!slash) { strcpy(name, part); return fd; }
    int next = openat(fd, part, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
    if (next < 0) { close(fd); return -1; }
    if (close(fd)) { close(next); return -1; }
    fd = next; part = slash + 1;
  }
}
static int parent_still_rooted(void) {
  char name[MAX_PATH_BYTES + 1]; struct stat held, current;
  int fd = open_parent(requested_path, name); if (fd < 0) return 0;
  int matches = !fstat(parent_fd, &held) && !fstat(fd, &current) &&
    held.st_dev == current.st_dev && held.st_ino == current.st_ino;
  if (close(fd)) return 0;
  return matches;
}
static int read_target(const char *name, unsigned char **content, uint32_t *length,
    struct stat *identity, int *exists, int mutation) {
  int fd = openat(parent_fd, name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  if (fd < 0) {
    if (errno == ENOENT) { *exists = 0; *length = 0; *content = NULL; return 0; }
    return -1;
  }
  int result = -1; struct stat after;
  if (fstat(fd, identity) || !S_ISREG(identity->st_mode) || identity->st_size < 0 ||
      (uint64_t)identity->st_size > MAX_CONTENT || (mutation &&
      (identity->st_nlink != 1 || identity->st_uid != geteuid() || (identity->st_mode & 07000)))) goto done;
  uint32_t expected = (uint32_t)identity->st_size;
  unsigned char *bytes = malloc((size_t)expected + 1); if (!bytes) goto done;
  size_t total = 0;
  while (total <= expected) {
    if (stopped) { free(bytes); goto done; }
    ssize_t got = read(fd, bytes + total, (size_t)expected + 1 - total);
    if (got < 0 && errno == EINTR) continue;
    if (got < 0) { free(bytes); goto done; }
    if (!got) break;
    total += (size_t)got;
  }
  if (total != expected || fstat(fd, &after) || !same_stat(identity, &after)) { free(bytes); goto done; }
  *content = bytes; *length = expected; *exists = 1; result = 0;
done:
  if (close(fd) && result == 0) { free(*content); *content = NULL; result = -1; }
  return result;
}
static int create_stage(void) {
  unsigned char random[16];
  int entropy = open("/dev/urandom", O_RDONLY | O_NOFOLLOW);
  if (entropy < 0) return -1;
  int result = read_exact(entropy, random, sizeof(random));
  if (close(entropy)) result = -1;
  if (result) return -1;
  strcpy(temporary, ".legioncode-edit-");
  size_t prefix = strlen(temporary);
  for (size_t i = 0; i < sizeof(random); i++) snprintf(temporary + prefix + i * 2, 3, "%02x", random[i]);
  strcat(temporary, ".tmp");
  staged_fd = openat(parent_fd, temporary, O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW, 0600);
  if (staged_fd < 0) temporary[0] = 0;
  return staged_fd;
}
static int verify_stage(const char *name, int strict) {
  struct stat named, held;
  if (fstatat(parent_fd, name, &named, AT_SYMLINK_NOFOLLOW) || fstat(staged_fd, &held) ||
      !S_ISREG(named.st_mode) || named.st_dev != held.st_dev || named.st_ino != held.st_ino ||
      held.st_dev != staged_stat.st_dev || held.st_ino != staged_stat.st_ino ||
      held.st_size != (off_t)staged_length || held.st_nlink != 1 ||
      held.st_mode != staged_stat.st_mode || (strict && !same_stat(&staged_stat, &held))) return 0;
  unsigned char chunk[16384]; size_t offset = 0;
  while (offset < staged_length) {
    size_t wanted = staged_length - offset; if (wanted > sizeof(chunk)) wanted = sizeof(chunk);
    ssize_t got = pread(staged_fd, chunk, wanted, (off_t)offset);
    if (got < 0 && errno == EINTR) continue;
    if (got <= 0 || memcmp(chunk, staged_content + offset, (size_t)got)) return 0;
    offset += (size_t)got;
  }
  struct stat after;
  return !fstat(staged_fd, &after) && same_stat(&held, &after);
}

#define DIRECTORY_LIMIT 200U
#define DIRECTORY_BYTES (64U * 1024U)
#define DIRECTORY_SCAN 100000U
#define NAME_BYTES 1024U
#define VERSION_BYTES 192U
struct directory_entry { char *name; uint32_t length, mode; uint64_t bytes; unsigned char kind; };
static int write_u64(uint64_t value) {
  unsigned char bytes[8];
  for (unsigned int i = 0; i < 8; i++) bytes[7 - i] = (unsigned char)(value >> (i * 8));
  return write_exact(1, bytes, 8);
}
static int open_directory(const char *path) {
  if (!strcmp(path, ".")) return openat(3, ".", O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
  char name[MAX_PATH_BYTES + 1];
  int parent = open_parent(path, name); if (parent < 0) return -1;
  int fd = openat(parent, name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
  if (close(parent)) { if (fd >= 0) close(fd); return -1; }
  return fd;
}
static int directory_version(const struct stat *value, char *version, size_t capacity) {
#if defined(__APPLE__)
  int length = snprintf(version, capacity, "%jx:%jx:%jd:%ld:%jd:%ld", (uintmax_t)value->st_dev,
    (uintmax_t)value->st_ino, (intmax_t)value->st_mtimespec.tv_sec, value->st_mtimespec.tv_nsec,
    (intmax_t)value->st_ctimespec.tv_sec, value->st_ctimespec.tv_nsec);
#else
  int length = snprintf(version, capacity, "%jx:%jx:%jd:%ld:%jd:%ld", (uintmax_t)value->st_dev,
    (uintmax_t)value->st_ino, (intmax_t)value->st_mtim.tv_sec, value->st_mtim.tv_nsec,
    (intmax_t)value->st_ctim.tv_sec, value->st_ctim.tv_nsec);
#endif
  return length > 0 && (size_t)length < capacity ? length : -1;
}
static int owned_stage_name(const char *name) {
  if (strlen(name) != 53 || strncasecmp(name, ".legioncode-edit-", 17) || strcasecmp(name + 49, ".tmp")) return 0;
  for (size_t i = 17; i < 49; i++) {
    unsigned char c = (unsigned char)name[i];
    if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F'))) return 0;
  }
  return 1;
}
static int list_directory(void) {
  uint32_t limit, expected_length, after_length, count = 0, scanned = 0, eligible = 0, returned = 0;
  char expected[VERSION_BYTES + 1], after[NAME_BYTES + 1], version[VERSION_BYTES + 1];
  struct directory_entry entries[DIRECTORY_LIMIT]; memset(entries, 0, sizeof(entries));
  struct stat before, current; DIR *stream = NULL; int result = 1;
  if (read_u32(&limit) || !limit || limit > DIRECTORY_LIMIT || read_u32(&expected_length) ||
      expected_length > VERSION_BYTES || read_exact(0, expected, expected_length) ||
      read_u32(&after_length) || after_length > NAME_BYTES || read_exact(0, after, after_length))
    return stopped ? cancelled() : fail(1, "Invalid bounded directory request");
  if (memchr(expected, 0, expected_length) || memchr(after, 0, after_length) ||
      (!expected_length != !after_length)) return fail(1, "Invalid directory cursor");
  expected[expected_length] = 0; after[after_length] = 0;
  if (strchr(after, '/') || strchr(after, '\\')) return fail(1, "Invalid directory cursor name");
  parent_fd = open_directory(requested_path);
  if (parent_fd < 0 || fstat(parent_fd, &before) || !S_ISDIR(before.st_mode))
    return fail(5, "Requested workspace directory is unavailable or symbolic");
  int version_length = directory_version(&before, version, sizeof(version));
  if (version_length < 0) return fail(3, "Directory version cannot be represented");
  if (expected_length && strcmp(expected, version)) return fail(2, "Directory changed; restart pagination");
  /* The selected directory is a fresh open description, including root '.'.
   * fdopendir owns only its duplicate; no listing advances the grant FD offset. */
  int duplicate = dup(parent_fd);
  if (duplicate < 0) return fail(3, "Unable to open directory stream");
  stream = fdopendir(duplicate);
  if (!stream) { close(duplicate); return fail(3, "Unable to open directory stream"); }
  for (;;) {
    if (stopped) { result = cancelled(); goto done; }
    errno = 0;
    struct dirent *entry = readdir(stream);
    if (!entry) {
      if (errno) { result = stopped ? cancelled() : fail(3, "Directory enumeration failed"); goto done; }
      break;
    }
    if (++scanned > DIRECTORY_SCAN) { result = fail(5, "Directory exceeds the bounded scan limit"); goto done; }
    const char *name = entry->d_name;
    if (!strcmp(name, ".") || !strcmp(name, "..") || !strcasecmp(name, ".git") || owned_stage_name(name)) continue;
    size_t length = strnlen(name, NAME_BYTES + 1);
    if (!length || length > NAME_BYTES) { result = fail(5, "Directory name exceeds supported bounds"); goto done; }
    if (strcmp(name, after) <= 0) continue;
    eligible++;
    if (count == limit && strcmp(name, entries[count - 1].name) >= 0) continue;
    char *copy = strdup(name);
    if (!copy) { result = fail(3, "Unable to buffer directory entry"); goto done; }
    if (count == limit) { free(entries[count - 1].name); count--; }
    uint32_t position = 0;
    while (position < count && strcmp(entries[position].name, name) < 0) position++;
    memmove(entries + position + 1, entries + position, (count - position) * sizeof(entries[0]));
    memset(entries + position, 0, sizeof(entries[0]));
    entries[position].name = copy; entries[position].length = (uint32_t)length; count++;
  }
  uint32_t bytes = 10U + (uint32_t)version_length;
  for (uint32_t i = 0; i < count; i++) {
    if (bytes + 17U + entries[i].length > DIRECTORY_BYTES) break;
    if (stopped) { result = cancelled(); goto done; }
    struct stat metadata;
    if (fstatat(parent_fd, entries[i].name, &metadata, AT_SYMLINK_NOFOLLOW)) {
      result = errno == ENOENT ? fail(2, "Directory entry changed during listing") : fail(3, "Directory entry metadata is unavailable");
      goto done;
    }
    if (metadata.st_size < 0) { result = fail(5, "Directory entry size cannot be represented"); goto done; }
    entries[i].kind = S_ISREG(metadata.st_mode) ? 'f' : S_ISDIR(metadata.st_mode) ? 'd' : S_ISLNK(metadata.st_mode) ? 'l' : 'o';
    entries[i].mode = (uint32_t)(metadata.st_mode & 07777);
    entries[i].bytes = (uint64_t)metadata.st_size;
    bytes += 17U + entries[i].length; returned++;
  }
  int reachable = open_directory(requested_path); struct stat rooted;
  int stable = reachable >= 0 && !fstat(reachable, &rooted) && !fstat(parent_fd, &current) &&
    rooted.st_dev == before.st_dev && rooted.st_ino == before.st_ino && same_stat(&before, &current);
  if (reachable >= 0 && close(reachable)) stable = 0;
  if (!stable) { result = fail(2, "Directory changed during listing"); goto done; }
  if (stopped) { result = cancelled(); goto done; }
  if (eligible && !returned) { result = fail(5, "Directory page cannot fit its byte budget"); goto done; }
  unsigned char header[2] = {'D', (unsigned char)(eligible > returned)};
  if (write_exact(1, header, 2) || write_u32((uint32_t)version_length) || write_exact(1, version, (size_t)version_length) || write_u32(returned)) goto done;
  for (uint32_t i = 0; i < returned; i++) {
    if (write_exact(1, &entries[i].kind, 1) || write_u32(entries[i].length) || write_exact(1, entries[i].name, entries[i].length) ||
        write_u64(entries[i].bytes) || write_u32(entries[i].mode)) goto done;
  }
  result = 0;
done:
  if (stream && closedir(stream)) result = 2;
  for (uint32_t i = 0; i < count; i++) free(entries[i].name);
  return result;
}

#include "legioncode-git-metadata.h"

#include "legioncode-fs-transaction.h"
#include "legioncode-worker-retirement.h"

/* Q probes both allocation and retirement without mutating storage. */
static int probe_worker_storage(void) {
#if defined(__APPLE__) && defined(RENAME_EXCL)
  struct statfs volume;
  struct stat profile;
  if (fstat(3, &profile) || !S_ISDIR(profile.st_mode) || profile.st_uid != geteuid() ||
      (profile.st_mode & 0077) || !profile.st_ino || !worker_ns(profile.st_birthtimespec) ||
      fstatfs(3, &volume) || !(volume.f_flags & MNT_LOCAL) || (volume.f_flags & MNT_RDONLY) ||
      strcmp(volume.f_fstypename, "apfs")) return 1;
  return write_exact(1, "LCWR\2Q", 6) ? 1 : 0;
#else
  return 1;
#endif
}

static int inspect_git_entry(void) {
  struct stat root, entry;
  unsigned char extra, receipt[2] = {'K', 1};
  if (strcmp(requested_path, ".")) return fail(1, "Git entry inspection requires the workspace root");
  ssize_t count;
  do { count = read(0, &extra, 1); } while (count < 0 && errno == EINTR && !stopped);
  if (stopped) return cancelled();
  if (count != 0) return fail(1, "Invalid Git entry request framing");
  if (fstat(3, &root) || !S_ISDIR(root.st_mode)) return fail(5, "Workspace root is unavailable");
  if (fstatat(3, ".git", &entry, AT_SYMLINK_NOFOLLOW)) {
    if (errno != ENOENT) return fail(5, "Git entry could not be inspected");
    receipt[1] = 0;
  }
  if (stopped) return cancelled();
  return write_exact(1, receipt, sizeof(receipt)) ? 1 : 0;
}

static bool borrowed_common_git_fence(const lc_child_intent *root_header) {
  lc_child_intent common_header;
  struct stat lease;
  if (fstat(COMMON_GIT_LEASE_FD, &lease) || !S_ISREG(lease.st_mode) ||
      lease.st_nlink != 1 || lease.st_uid != geteuid() || (lease.st_mode & 0777) != 0600 ||
      !lc_borrowed_header(COMMON_GIT_LEASE_FD, COMMON_GIT_DIRECTORY_FD, &common_header))
    return false;
  /* H binds separate directory/fence pairs to the same protected namespace. */
  return !memcmp(root_header->bytes + 40, common_header.bytes + 40, 16) &&
         memcmp(root_header->bytes + 24, common_header.bytes + 24, 16) &&
         memcmp(root_header->bytes + 56, common_header.bytes + 56, 16);
}

/* Keep the same file identity and binary checks as R. Only the requested
 * window crosses the helper pipe, including for a multi-megabyte single line. */
static int send_window(const unsigned char *bytes, uint32_t length, int exists) {
  uint32_t offset, limit, column;
  if (read_u32(&offset) || read_u32(&limit) || read_u32(&column) ||
      !limit || limit > 1000 || offset > MAX_CONTENT || column > MAX_CONTENT)
    return fail(1, "Invalid line window");
  if (length && memchr(bytes, 0, length)) return fail(5, "Binary file");
  uint32_t start = length, end = length, total = 0;
  for (uint32_t i = 0; i < length; ++i) {
    if (i && bytes[i-1] != '\n') continue;
    if (total == offset) {
      start = i;
      if (column) {
        if (column >= length - i || memchr(bytes + i, '\n', column) ||
            bytes[i + column] == '\n' || (bytes[i + column] & 0xc0) == 0x80)
          return fail(1, "Invalid continuation column");
        start += column;
      }
    }
    if (total == offset + limit) end = i;
    ++total;
  }
  if (exists && column && offset >= total) return fail(1, "Missing continuation line");
  unsigned char partial = 0;
  if (end - start > 16384) {
    end = start + 16384;
    while (end > start && (bytes[end] & 0xc0) == 0x80) --end;
    if (end > start && bytes[end - 1] == '\r' && bytes[end] == '\n') --end;
    if (end == start) return fail(5, "Invalid UTF-8 window");
    partial = bytes[end - 1] != '\n' && bytes[end] != '\n' &&
              !(bytes[end] == '\r' && end + 1 < length && bytes[end + 1] == '\n');
  }
  unsigned char tag[] = { 'W', (unsigned char)exists };
  if (write_exact(1, tag, 2) || write_u32(total) || write_exact(1, &partial, 1) ||
      write_u32(end - start) || (end > start && write_exact(1, bytes + start, end - start))) return 1;
  return 0;
}

static int run(void) {
  unsigned char header[6]; uint32_t path_length; char name[MAX_PATH_BYTES + 1];
  if (read_exact(0, header, 6)) return stopped ? cancelled() : fail(1, "Invalid native filesystem protocol");
  if (!memcmp(header, "LCWR\2Q", 6)) return probe_worker_storage();
  if (!memcmp(header, "LCWR\2A", 6)) return run_worker_allocation();
  if (!memcmp(header, "LCWR\2X", 6)) return run_worker_retirement();
  if (memcmp(header, "LCFM", 4) ||
      (header[4] != 1 && (header[4] != 2 || header[5] != 'T')) ||
      (header[5] != 'B' && header[5] != 'R' && header[5] != 'W' && header[5] != 'M' && header[5] != 'D' && header[5] != 'T' && header[5] != 'I' && header[5] != 'G' && header[5] != 'K') ||
      read_u32(&path_length) || !path_length || path_length > MAX_PATH_BYTES ||
      read_exact(0, requested_path, path_length)) return stopped ? cancelled() : fail(1, "Invalid native filesystem protocol");
  if (memchr(requested_path, 0, path_length)) return fail(1, "NUL is not allowed in a workspace path");
  requested_path[path_length] = 0;
  if (header[5] == 'K') return inspect_git_entry();
  if (header[5] == 'I' || header[5] == 'G') return inspect_git_metadata(header[5] == 'G');
  if (header[5] == 'T') {
    lc_child_intent writer_header;
    if (!lc_borrowed_header(6, 3, &writer_header)) return fail(5, "Writer intent authority is unavailable");
    bool with_common_fence = header[4] == 2;
    if (with_common_fence && !borrowed_common_git_fence(&writer_header))
      return fail(5, "Common Git writer fence is unavailable");
    return run_private_transaction(requested_path, with_common_fence ? COMMON_GIT_DIRECTORY_FD : -1);
  }
  if (header[5] == 'D') return list_directory();
  uint32_t batch = 0;
next_source:
  parent_fd = open_parent(requested_path, name);
  if (parent_fd < 0) return fail(5, "Workspace parent must exist without symlinks or protected components");
  unsigned char *original = NULL; uint32_t original_length = 0; struct stat original_stat; int existed = 0;
  /* Retain the borrowed canonical writer open description at FD6 through all
   * mutation and cleanup work. Never reopen, unlock, unlink or close it here. */
  if (header[5] == 'M') {
    struct stat lease;
    lc_child_intent writer_header;
    if (fstat(6, &lease) || !S_ISREG(lease.st_mode))
      return fail(5, "Mutation requires the trusted canonical writer lease FD6");
    if (!lc_borrowed_header(6, 3, &writer_header)) return fail(5, "Writer intent authority is unavailable");
  }
  if (read_target(name, &original, &original_length, &original_stat, &existed, header[5] == 'M'))
    return stopped ? cancelled() : fail(5, "Target is not a stable supported regular file");
  if (!parent_still_rooted()) { free(original); return fail(2, "Read parent no longer belongs to the granted root"); }
  if (header[5] == 'W') {
    int result = send_window(original, original_length, existed);
    free(original);
    return result;
  }
  if (header[5] == 'B' && existed && (original_stat.st_nlink != 1 || original_length > 512U * 1024U)) {
    free(original); original = NULL; original_length = 0; existed = 0;
  }
  unsigned char inspected[2] = {'I', (unsigned char)existed};
  if (write_exact(1, inspected, 2) || write_u32(original_length) || write_exact(1, original, original_length)) { free(original); return 1; }
  if (header[5] == 'R') { free(original); return 0; }
  if (header[5] == 'B') {
    free(original);
    int closed = close(parent_fd);
    parent_fd = -1;
    if (closed || read_u32(&path_length)) return stopped ? cancelled() : fail(1, "Incomplete source batch");
    if (!path_length) return 0;
    if (++batch >= 32 || path_length > MAX_PATH_BYTES || read_exact(0, requested_path, path_length) ||
        memchr(requested_path, 0, path_length)) return fail(1, "Invalid source batch");
    requested_path[path_length] = 0;
    goto next_source;
  }
  unsigned char command;
  if (read_exact(0, &command, 1) || command != 'S' || read_u32(&staged_length) || staged_length > MAX_CONTENT) {
    free(original); return stopped ? cancelled() : fail(1, "Invalid staged file frame");
  }
  staged_content = malloc((size_t)staged_length + 1);
  if (!staged_content) { free(original); return fail(3, "Unable to allocate staged file"); }
  if (read_exact(0, staged_content, staged_length)) { free(original); return stopped ? cancelled() : fail(1, "Incomplete staged file frame"); }
  if (!parent_still_rooted() || create_stage() < 0) { free(original); return stopped ? cancelled() : fail(3, "Unable to create rooted staged file"); }
  if (write_exact(staged_fd, staged_content, staged_length) ||
      (existed && fchown(staged_fd, (uid_t)-1, original_stat.st_gid)) ||
      (existed && fchmod(staged_fd, original_stat.st_mode & 0777)) || fsync(staged_fd) || fstat(staged_fd, &staged_stat)) {
    free(original); return stopped ? cancelled() : fail(3, "Unable to persist staged file");
  }
  if (stopped) { free(original); return cancelled(); }
  if (write_exact(1, "S", 1) || read_exact(0, &command, 1) || command != 'C') {
    free(original); return stopped ? cancelled() : fail(1, "Commit was not authorized");
  }
  unsigned char *current = NULL; uint32_t current_length = 0; struct stat current_stat; int current_exists = 0;
  int changed = !parent_still_rooted() || read_target(name, &current, &current_length, &current_stat, &current_exists, 1) ||
    existed != current_exists || original_length != current_length ||
    (existed && (!same_stat(&original_stat, &current_stat) || memcmp(original, current, original_length))) || !verify_stage(temporary, 1);
  free(original); free(current);
  if (stopped) return cancelled();
  if (changed) return fail(2, "Edit conflict: parent, target or staged content changed before commit");
  if (existed) {
    if (renameat(parent_fd, temporary, parent_fd, name)) return fail(3, "Atomic file replacement failed");
    temporary[0] = 0;
  } else {
    if (linkat(parent_fd, temporary, parent_fd, name, 0)) {
      return errno == EEXIST ? fail(2, "New file already exists") : fail(3, "New file publication failed");
    }
    if (unlinkat(parent_fd, temporary, 0)) return fail(3, "Created file but staged-link cleanup failed");
    temporary[0] = 0;
  }
  /* Stop racing commit cannot reverse it. Check actual published inode/bytes and sync. */
  if (!verify_stage(name, 0) || fsync(parent_fd)) return fail(3, "File commit outcome requires workspace capture");
  return write_exact(1, "C", 1) ? 1 : 0;
}
int main(void) {
  struct sigaction action; memset(&action, 0, sizeof(action)); action.sa_handler = on_stop;
  sigemptyset(&action.sa_mask);
  if (sigaction(SIGTERM, &action, NULL) || sigaction(SIGINT, &action, NULL) || signal(SIGPIPE, SIG_IGN) == SIG_ERR) return 1;
  int result = run();
  if (temporary[0] && parent_fd >= 0 && staged_fd >= 0) {
    struct stat named, held;
    if (fstat(staged_fd, &held)) result = 2;
    else if (fstatat(parent_fd, temporary, &named, AT_SYMLINK_NOFOLLOW)) {
      if (errno != ENOENT || held.st_nlink != 0) result = 2;
    } else if (named.st_dev == held.st_dev && named.st_ino == held.st_ino) {
      if (unlinkat(parent_fd, temporary, 0)) {
        if (errno != ENOENT || fstat(staged_fd, &held) || held.st_nlink != 0) result = 2;
      }
    } else if (held.st_nlink != 0) {
      /* The owned staged inode was moved; never delete a substituted entry. */
      result = 2;
    }
  }
  if (staged_fd >= 0 && close(staged_fd)) result = 2;
  if (parent_fd >= 0 && close(parent_fd)) result = 2;
  free(staged_content); return result;
}
