#ifndef LEGIONCODE_WORKER_RETIREMENT_H
#define LEGIONCODE_WORKER_RETIREMENT_H

/* LCWR/1 is host-only. FD3 is the private profile and FD4 its original
 * journal. No workspace operation can select this protocol. The bounded
 * manifest is depth-first, with component names only, never absolute targets. */
#if defined(__APPLE__) && defined(RENAME_EXCL)
#include <sys/mount.h>

typedef struct {
  const char *name;
  unsigned depth, directory;
  uint64_t device, inode, birth, change;
} worker_item;

typedef struct {
  const char *profile;
  worker_item anchor, journal;
  worker_item *items;
  uint32_t count, index;
  pid_t owner;
} worker_plan;

static uint64_t worker_ns(struct timespec t) {
  return (uint64_t)t.tv_sec * 1000000000ULL + (uint64_t)t.tv_nsec;
}

static bool worker_matches(const worker_item *item, const struct stat *st, bool private_only, bool moved) {
  return st->st_uid == geteuid() && !(st->st_mode & (private_only ? 0077 : 0022)) &&
    item->device == (uint64_t)st->st_dev && item->inode && item->inode == (uint64_t)st->st_ino &&
    item->birth && item->birth == worker_ns(st->st_birthtimespec) &&
    (item->directory ? S_ISDIR(st->st_mode) :
      (S_ISREG(st->st_mode) && st->st_nlink == 1 && (moved || item->change == worker_ns(st->st_ctimespec))));
}

static bool worker_path(int fd, const char *expected) {
  char actual[PATH_MAX];
  return !fcntl(fd, F_GETPATH, actual) && !strcmp(actual, expected);
}

static bool worker_bound(int parent, const worker_item *item, int fd, bool private_only) {
  struct stat held, named;
  return !fstat(fd, &held) && worker_matches(item, &held, private_only, false) &&
    !fstatat(parent, item->name, &named, AT_SYMLINK_NOFOLLOW) && same_stat(&held, &named);
}

static bool worker_current(const worker_plan *plan) {
  struct stat profile;
  return !stopped && plan->owner > 1 && getppid() == plan->owner &&
    !fstat(3, &profile) && worker_matches(&plan->anchor, &profile, true, false) &&
    worker_path(3, plan->profile) && worker_bound(3, &plan->journal, 4, true);
}

static bool worker_empty(int fd) {
  int copy = openat(fd, ".", O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
  if (copy < 0) return false;
  DIR *dir = fdopendir(copy);
  if (!dir) { close(copy); return false; }
  struct dirent *entry;
  errno = 0;
  do { entry = readdir(dir); }
  while (entry && (!strcmp(entry->d_name, ".") || !strcmp(entry->d_name, "..")));
  bool empty = !entry && !errno;
  return !closedir(dir) && empty;
}

static bool worker_absent(int parent, const char *name) {
  struct stat unexpected;
  return fstatat(parent, name, &unexpected, AT_SYMLINK_NOFOLLOW) == -1 && errno == ENOENT;
}

/* Never unlink the name that was inspected. Atomically claim into a
 * single-use, unpredictable slot in the pinned private profile. If a name
 * was switched, restore without replacement or leave it for review. */
static bool worker_claim(worker_plan *plan, int parent, const char *parent_path,
                         const worker_item *item, int fd, bool private_only) {
  unsigned char nonce[24];
  char slot[sizeof(".worker-retire-") + 2 * sizeof(nonce)] = ".worker-retire-";
  arc4random_buf(nonce, sizeof(nonce));
  for (size_t i = 0; i < sizeof(nonce); ++i)
    snprintf(slot + sizeof(".worker-retire-") - 1 + 2 * i, 3, "%02x", nonce[i]);
  struct stat before, held, named;
  if ((item->directory && !worker_empty(fd)) || !worker_current(plan) ||
      !worker_path(parent, parent_path) || fstat(fd, &before) ||
      !worker_bound(parent, item, fd, private_only) || stopped ||
      renameatx_np(parent, item->name, 3, slot, RENAME_EXCL)) return false;

  /* A rename can change ctime. Check it before the claim and compare the
   * claimed name to the still-open original afterwards, including ctime. */
  if (fstat(fd, &held) || !worker_matches(item, &held, private_only, true) ||
      before.st_mode != held.st_mode || before.st_size != held.st_size ||
      worker_ns(before.st_mtimespec) != worker_ns(held.st_mtimespec) ||
      !worker_path(3, plan->profile) || !worker_path(parent, parent_path) ||
      (fd != 4 && !worker_current(plan)) ||
      fstatat(3, slot, &named, AT_SYMLINK_NOFOLLOW) || !same_stat(&held, &named) ||
      unlinkat(3, slot, item->directory ? AT_REMOVEDIR : 0)) {
    (void)renameatx_np(3, slot, parent, item->name, RENAME_EXCL);
    return false;
  }
  /* Directory link counts are filesystem-specific. The kernel accepted
   * AT_REMOVEDIR only for an empty directory. Check both names as well. */
  return !fstat(fd, &held) && (item->directory || !held.st_nlink) &&
    worker_absent(3, slot) && worker_absent(parent, item->name);
}

static bool worker_walk(worker_plan *plan, int parent, const char *parent_path,
                        unsigned depth, bool metadata, bool remove_entries) {
  if (stopped || plan->index >= plan->count || depth > 64) return false;
  const worker_item *item = &plan->items[plan->index++];
  char path[PATH_MAX];
  int length = snprintf(path, sizeof(path), "%s/%s", parent_path, item->name);
  if (length < 0 || (size_t)length >= sizeof(path) || item->depth != depth) return false;
  bool private_only = !depth || !metadata;
  struct stat named;
  if (fstatat(parent, item->name, &named, AT_SYMLINK_NOFOLLOW) ||
      !worker_matches(item, &named, private_only, false)) return false;
  int fd = openat(parent, item->name, O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_EXLOCK |
    (item->directory ? O_DIRECTORY : 0));
  if (fd < 0) return false;
  bool ok = worker_bound(parent, item, fd, private_only) && worker_path(fd, path);
  if (ok && item->directory) {
    bool children_metadata = metadata || (depth == 1 && !strcmp(item->name, ".git"));
    /* Compare the complete enumeration before any removal. Reordering,
     * duplicates, new entries and aliases all fail closed. */
    DIR *dir = NULL;
    if (!remove_entries) {
      int copy = dup(fd);
      if (copy < 0 || !(dir = fdopendir(copy))) {
        if (copy >= 0) close(copy);
        ok = false;
      }
    }
    while (ok) {
      bool child = plan->index < plan->count && plan->items[plan->index].depth > depth;
      if (dir) {
        errno = 0;
        struct dirent *entry;
        do { entry = readdir(dir); }
        while (entry && (!strcmp(entry->d_name, ".") || !strcmp(entry->d_name, "..")));
        if (errno || (entry != NULL) != child || (entry && strcmp(entry->d_name, plan->items[plan->index].name))) {
          ok = false; break;
        }
      }
      if (!child) break;
      ok = worker_walk(plan, fd, path, depth + 1, children_metadata, remove_entries);
    }
    if (dir && closedir(dir)) ok = false;
  }
  if (ok && remove_entries) ok = worker_claim(plan, parent, parent_path, item, fd, private_only);
  return !close(fd) && ok;
}

static bool worker_root(const worker_item *item, const char *prefix) {
  size_t n = strlen(prefix);
  return item->directory && !item->depth && !strncmp(item->name, prefix, n) &&
    strlen(item->name) == n + 6 && strspn(item->name + n,
      "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789") == 6;
}

/* depth, kind, four big-endian u64s, NUL-terminated name. */
static bool worker_decode(unsigned char **cursor, const unsigned char *end, worker_item *item, bool profile) {
  unsigned char *p = *cursor;
  if (end - p < 36 || p[1] > 1) return false;
  unsigned char *nul = memchr(p + 34, 0, (size_t)(end - p - 34));
  if (!nul || nul == p + 34 || nul - (p + 34) >= (profile ? PATH_MAX : 256)) return false;
  item->depth = p[0]; item->directory = p[1];
  item->device = lc_get64(p + 2); item->inode = lc_get64(p + 10);
  item->birth = lc_get64(p + 18); item->change = lc_get64(p + 26);
  item->name = (const char *)p + 34;
  *cursor = nul + 1;
  return profile ? item->name[0] == '/' && strcmp(item->name, "/") :
    !strchr(item->name, '/') && strcmp(item->name, ".") && strcmp(item->name, "..");
}

static bool worker_retire(unsigned char *bytes, uint32_t length, worker_plan *plan) {
  const unsigned char *end = bytes + length;
  unsigned char *p = bytes;
  struct statfs volume;
  if (fstatfs(3, &volume) || !(volume.f_flags & MNT_LOCAL) || strcmp(volume.f_fstypename, "apfs") ||
      !worker_decode(&p, end, &plan->anchor, true) || !plan->anchor.directory || plan->anchor.depth ||
      !worker_decode(&p, end, &plan->journal, false) || plan->journal.directory || plan->journal.depth ||
      plan->journal.device != plan->anchor.device) return false;
  plan->profile = plan->anchor.name;
  for (uint32_t i = 0; i < plan->count; ++i)
    if (!worker_decode(&p, end, &plan->items[i], false) || plan->items[i].device != plan->anchor.device) return false;
  char journal[64];
  if (p != end || !worker_root(plan->items, "worker-")) return false;
  snprintf(journal, sizeof(journal), "%s.checkout-v1", plan->items[0].name);
  if (strcmp(journal, plan->journal.name) || flock(4, LOCK_EX | LOCK_NB)) return false;
  if (!worker_current(plan) || !worker_walk(plan, 3, plan->profile, 0, false, false)) return false;
  uint32_t checkout_end = plan->index;
  if (checkout_end < plan->count) {
    if (!worker_root(&plan->items[checkout_end], "worker-tmp-") ||
        !worker_walk(plan, 3, plan->profile, 0, true, false) || plan->index != plan->count) return false;
    /* Keep the original checkout root available for replay while removing scratch. */
    plan->index = checkout_end;
    if (!worker_walk(plan, 3, plan->profile, 0, true, true) || plan->index != plan->count) return false;
  }
  plan->index = 0;
  if (!worker_walk(plan, 3, plan->profile, 0, false, true) || plan->index != checkout_end) return false;
  if (fsync(3) || !worker_absent(3, plan->items[0].name) ||
      (checkout_end < plan->count && !worker_absent(3, plan->items[checkout_end].name))) return false;
  return worker_claim(plan, 3, plan->profile, &plan->journal, 4, true) && !fsync(3);
}

static int run_worker_retirement(void) {
  worker_plan plan = { .owner = getppid() };
  uint32_t length;
  if (read_u32(&length) || !length || length > 48U * 1024U * 1024U ||
      read_u32(&plan.count) || !plan.count || plan.count > 150000) return 1;
  unsigned char *bytes = malloc(length);
  plan.items = calloc(plan.count, sizeof(worker_item));
  unsigned char extra;
  bool ok = bytes && plan.items && !read_exact(0, bytes, length) && read(0, &extra, 1) == 0 &&
    worker_retire(bytes, length, &plan);
  free(plan.items); free(bytes);
  return ok && !write_exact(1, "retired\n", 8) ? 0 : 1;
}
#else
static int run_worker_retirement(void) { return 1; }
#endif
#endif
