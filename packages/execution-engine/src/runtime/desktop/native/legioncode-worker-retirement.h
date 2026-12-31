#ifndef LEGIONCODE_WORKER_RETIREMENT_H
#define LEGIONCODE_WORKER_RETIREMENT_H

/* LCWR/2 is host-only. FD3 is the private profile and FD4 its original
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
  unsigned char mode, pending;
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

#include "legioncode-worker-claims.h"

/* Never unlink the name that was inspected. Atomically claim into a
 * single-use, unpredictable slot in the pinned private profile. If a name
 * was switched, restore without replacement or leave it for review. */
static bool worker_claim(worker_plan *plan, int parent, const char *parent_path,
                         const worker_item *item, int fd, bool private_only) {
  worker_intent claim;
  char slot[96];
  bool root = item == plan->items;
  struct stat before, held, named;
  if ((item->directory && !worker_empty(fd)) || !worker_current(plan) ||
      !worker_path(parent, parent_path) || fstat(fd, &before) ||
      !worker_bound(parent, item, fd, private_only) ||
      !worker_begin(plan, root ? 'r' : item->directory ? 'd' : 'f', &before, &claim, slot) ||
      !worker_path(parent, parent_path) || !worker_bound(parent, item, fd, private_only) || stopped ||
      renameatx_np(parent, item->name, 3, slot, RENAME_EXCL)) return false;

  /* A rename can change ctime. Check it before the claim and compare the
   * claimed name to the still-open original afterwards, including ctime. */
  if (fstatat(3, slot, &named, AT_SYMLINK_NOFOLLOW)) return false;
  if (named.st_dev != before.st_dev || named.st_ino != before.st_ino) {
    if (worker_path(parent, parent_path)) (void)renameatx_np(3, slot, parent, item->name, RENAME_EXCL);
    return false;
  }
  /* A failed unlink or Stop leaves the verified object in its recorded
   * slot. Moving it back would invalidate its original ctime receipt. */
  if (fstat(fd, &held) || !worker_matches(item, &held, private_only, true) ||
      before.st_mode != held.st_mode || before.st_size != held.st_size ||
      worker_ns(before.st_mtimespec) != worker_ns(held.st_mtimespec) ||
      !worker_path(3, plan->profile) || !worker_path(parent, parent_path) ||
      !worker_current(plan) ||
      fstatat(3, slot, &named, AT_SYMLINK_NOFOLLOW) || !same_stat(&held, &named) ||
      unlinkat(3, slot, item->directory ? AT_REMOVEDIR : 0)) return false;
  /* Directory link counts are filesystem-specific. The kernel accepted
   * AT_REMOVEDIR only for an empty directory. Check both names as well. */
  return !fstat(fd, &held) && (item->directory || !held.st_nlink) &&
    worker_absent(3, slot) && worker_absent(parent, item->name) &&
    (root || worker_clear(plan, &claim));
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

static bool worker_finish(worker_plan *plan, const char *canonical) {
  worker_intent final;
  struct stat journal;
  char slot[96];
  return !fsync(3) && worker_absent(3, plan->items[0].name) &&
    !fstat(4, &journal) && worker_begin(plan, 'j', &journal, &final, slot) &&
    worker_finish_journal(plan, canonical, &final);
}

/* Only a verified root intent permits replay with no checkout.
 * A moved journal is itself the final claim and retains both intents. */
static bool worker_resume_root(worker_plan *plan, const char *canonical, off_t size) {
  worker_intent root, final;
  if (plan->mode != 'X' || !plan->pending ||
      !worker_read_claim(plan, size - 160 * plan->pending, &root) || root.bytes[8] != 'r' ||
      lc_get64(root.bytes + 40) != lc_get64(root.bytes + 96) ||
      lc_get64(root.bytes + 48) != lc_get64(root.bytes + 104) ||
      !worker_absent(3, plan->items[0].name)) return false;
  plan->items[0].inode = lc_get64(root.bytes + 40);
  plan->items[0].birth = lc_get64(root.bytes + 48);
  if (plan->pending == 2) {
    return worker_read_claim(plan, size - 160, &final) && final.bytes[8] == 'j' &&
      lc_get64(final.bytes + 96) == plan->items[0].inode &&
      lc_get64(final.bytes + 104) == plan->items[0].birth &&
      worker_finish_journal(plan, canonical, &final);
  }
  return !strcmp(canonical, plan->journal.name) && worker_reconcile(plan, &root) && worker_finish(plan, canonical);
}

static bool worker_partial(worker_plan *plan) {
  const worker_item *root = plan->items;
  if (plan->count < 2) return false;
  int fd = openat(3, root->name, O_RDONLY | O_NOFOLLOW | O_DIRECTORY | O_EXLOCK | O_NONBLOCK);
  if (fd < 0) return false;
  char path[PATH_MAX];
  int n = snprintf(path, sizeof(path), "%s/%s", plan->profile, root->name);
  bool ok = n > 0 && (size_t)n < sizeof(path) && worker_bound(3, root, fd, true) && worker_path(fd, path);
  const worker_item *target = root + 1;
  if (ok && plan->mode == 'S' && worker_root(target, "worker-tmp-")) {
    plan->index = 1;
    ok = worker_walk(plan, 3, plan->profile, 0, true, false) && plan->index == plan->count;
    plan->index = 1;
    ok = ok && worker_walk(plan, 3, plan->profile, 0, true, true) && plan->index == plan->count;
  } else if (ok && plan->mode == 'E' && plan->count == 2 && !target->directory &&
             !strncmp(target->name, ".worker-", 8) && strlen(target->name) == 44 &&
             strspn(target->name + 8, "0123456789abcdef-") == 36) {
    plan->index = 1;
    ok = worker_walk(plan, fd, path, 1, false, true);
  } else ok = false;
  return !close(fd) && ok && worker_current(plan);
}

static bool worker_retire(unsigned char *bytes, uint32_t length, worker_plan *plan) {
  const unsigned char *end = bytes + length;
  if (length < 2) return false;
  plan->mode = bytes[0];
  plan->pending = bytes[1];
  if (plan->pending > 2) return false;
  unsigned char *p = bytes + 2;
  struct statfs volume;
  if (fstatfs(3, &volume) || !(volume.f_flags & MNT_LOCAL) || strcmp(volume.f_fstypename, "apfs") ||
      !worker_decode(&p, end, &plan->anchor, true) || !plan->anchor.directory || plan->anchor.depth ||
      !worker_decode(&p, end, &plan->journal, false) || plan->journal.directory || plan->journal.depth ||
      plan->journal.device != plan->anchor.device) return false;
  plan->profile = plan->anchor.name;
  for (uint32_t i = 0; i < plan->count; ++i)
    if (!worker_decode(&p, end, &plan->items[i], false) || plan->items[i].device != plan->anchor.device) return false;
  char canonical[64], root[14];
  struct stat journal;
  if (p != end || strlen(plan->journal.name) < 13 || flock(4, LOCK_EX | LOCK_NB) ||
      !worker_current(plan) || fstat(4, &journal)) return false;
  memcpy(root, plan->journal.name, 13);
  root[13] = 0;
  snprintf(canonical, sizeof(canonical), "%s.checkout-v1", root);
  if (!plan->count) {
    plan->items[0] = (worker_item){ .name = root, .directory = 1 };
    return worker_root(plan->items, "worker-") && worker_resume_root(plan, canonical, journal.st_size);
  }
  if (!worker_root(plan->items, "worker-") || strcmp(root, plan->items[0].name) ||
      strcmp(canonical, plan->journal.name)) return false;
  if (plan->pending) {
    worker_intent claim;
    if (plan->mode != 'X' || plan->pending != 1 ||
        !worker_read_claim(plan, journal.st_size - 160, &claim) ||
        lc_get64(claim.bytes + 96) != plan->items[0].inode ||
        lc_get64(claim.bytes + 104) != plan->items[0].birth ||
        (claim.bytes[8] != 'd' && claim.bytes[8] != 'f' && claim.bytes[8] != 'r') ||
        !worker_reconcile(plan, &claim) || !worker_clear(plan, &claim)) return false;
  }
  if (plan->mode != 'X') return worker_partial(plan);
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
  return worker_finish(plan, canonical);
}

static int run_worker_retirement(void) {
  worker_plan plan = { .owner = getppid() };
  uint32_t length;
  if (read_u32(&length) || !length || length > 48U * 1024U * 1024U ||
      read_u32(&plan.count) || plan.count > 150000) return 1;
  unsigned char *bytes = malloc(length);
  plan.items = calloc(plan.count + 1, sizeof(worker_item));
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
