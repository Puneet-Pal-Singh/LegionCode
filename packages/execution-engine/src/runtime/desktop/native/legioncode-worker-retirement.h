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

static bool worker_profile_current(const worker_plan *plan) {
  struct stat profile;
  return !stopped && plan->owner > 1 && getppid() == plan->owner &&
    !fstat(3, &profile) && worker_matches(&plan->anchor, &profile, true, false) &&
    worker_path(3, plan->profile);
}

static bool worker_current(const worker_plan *plan) {
  return worker_profile_current(plan) && worker_bound(3, &plan->journal, 4, true);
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

/* Match the checkout-v1 digest over JSON string fields. Only the profile
 * can contain characters that JSON.stringify escapes. */
static int worker_record(const worker_plan *plan, pid_t pid, bool bound, char line[96]) {
  char path[6 * PATH_MAX + 16], input[sizeof(path) + 256], checkout[64] = "";
  size_t n = 0;
  for (const unsigned char *p = (const unsigned char *)plan->profile; *p; ++p) {
    if (n + 6 > 6 * PATH_MAX) return -1;
    static const char controls[] = "\b\t\n\f\r";
    const char *escape = strchr(controls, *p);
    if (escape) {
      path[n++] = '\\';
      path[n++] = "btnfr"[escape - controls];
    } else if (*p < 32) {
      snprintf(path + n, 7, "\\u%04x", (unsigned)*p);
      n += 6;
    } else {
      if (*p == '\\' || *p == '"') path[n++] = '\\';
      path[n++] = (char)*p;
    }
  }
  const worker_item *root = plan->items, *a = &plan->anchor, *j = &plan->journal;
  snprintf(path + n, sizeof(path) - n, "/%s", root->name);
  if (bound) snprintf(checkout, sizeof(checkout), "\"%" PRIx64 ":%" PRIx64 ":%" PRIx64 "\",",
    root->device, root->inode, root->birth);
  int len = snprintf(input, sizeof(input),
    "[\"%s\",\"%s\",\"%" PRIx64 ":%" PRIx64 ":%" PRIx64 "\",%s\"%" PRIx64 ":%" PRIx64 ":%" PRIx64 "\",\"%d\"]",
    bound ? "checkout-v1" : "allocate-root", path, a->device, a->inode, a->birth,
    checkout, j->device, j->inode, j->birth, (int)pid);
  unsigned char hash[32];
  if (len <= 0 || (size_t)len >= sizeof(input) || !CC_SHA256(input, (CC_LONG)len, hash)) return -1;
  int offset = snprintf(line, 96, "%s%d ", bound ? "" : "allocate-root ", (int)pid);
  if (offset <= 0 || offset + 66 > 96) return -1;
  for (unsigned i = 0; i < 32; ++i) snprintf(line + offset + 2 * i, 3, "%02x", hash[i]);
  line[offset + 64] = '\n';
  return offset + 65;
}

/* LCWR/2 A accepts only the anchored profile and one worker leaf. The
 * native owner keeps both new objects pinned through the durable binding. */
static bool worker_allocate(worker_plan *plan, int journal, unsigned char receipt[41]) {
  worker_item *root = plan->items;
  struct stat file, named, held;
  char line[96];
  if (fstat(journal, &file) || file.st_size || flock(journal, LOCK_EX | LOCK_NB)) return false;
  plan->journal.inode = file.st_ino;
  plan->journal.birth = worker_ns(file.st_birthtimespec);
  plan->journal.change = worker_ns(file.st_ctimespec);
  int intent = worker_record(plan, plan->owner, false, line);
  if (intent <= 0 || !worker_bound(3, &plan->journal, journal, true) ||
      write_exact(journal, line, (size_t)intent) || fsync(journal) || fsync(3) ||
      fstat(journal, &file) || file.st_size != intent) return false;
  plan->journal.change = worker_ns(file.st_ctimespec);
  if (!worker_bound(3, &plan->journal, journal, true) || !worker_profile_current(plan) ||
      mkdirat(3, root->name, 0700) || fstatat(3, root->name, &named, AT_SYMLINK_NOFOLLOW) ||
      !S_ISDIR(named.st_mode)) return false;
  root->inode = named.st_ino;
  root->birth = worker_ns(named.st_birthtimespec);
  int fd = openat(3, root->name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_NONBLOCK | O_EXLOCK);
  if (fd < 0) return false;
  /* Once created, finish custody even if the parent exits. No checkout
   * can be admitted without a separate successful receipt. */
  int binding = worker_record(plan, plan->owner, true, line);
  bool ok = binding > 0 && !fstat(fd, &held) && same_stat(&named, &held) &&
    worker_bound(3, root, fd, true) && worker_empty(fd) &&
    worker_bound(3, &plan->journal, journal, true) &&
    !write_exact(journal, line, (size_t)binding) && !fsync(journal) && !fsync(3) &&
    !fstat(journal, &file) && file.st_size == intent + binding;
  if (ok) {
    plan->journal.change = worker_ns(file.st_ctimespec);
    ok = worker_profile_current(plan) && worker_bound(3, root, fd, true) &&
      worker_bound(3, &plan->journal, journal, true);
  }
  if (close(fd) || !ok) return false;
  receipt[0] = 'A';
  lc_put64(receipt + 1, plan->journal.inode);
  lc_put64(receipt + 9, plan->journal.birth);
  lc_put64(receipt + 17, plan->journal.change);
  lc_put64(receipt + 25, root->inode);
  lc_put64(receipt + 33, root->birth);
  return true;
}

static int run_worker_allocation(void) {
  uint32_t length;
  char profile[PATH_MAX], name[14] = {0}, canonical[32];
  unsigned char identity[24], extra, receipt[41];
  struct statfs volume;
  if (read_u32(&length) || length < 2 || length >= sizeof(profile) ||
      read_exact(0, identity, sizeof(identity)) || read_exact(0, profile, length) ||
      profile[0] != '/' || memchr(profile, 0, length) || read_exact(0, name, 13) ||
      read(0, &extra, 1) != 0 || fstatfs(3, &volume) || !(volume.f_flags & MNT_LOCAL) ||
      (volume.f_flags & MNT_RDONLY) || strcmp(volume.f_fstypename, "apfs")) return 1;
  profile[length] = 0;
  worker_item root = { .name = name, .directory = 1, .device = lc_get64(identity) };
  worker_plan plan = { .profile = profile, .owner = getppid(), .items = &root,
    .anchor = { .name = profile, .directory = 1, .device = root.device,
      .inode = lc_get64(identity + 8), .birth = lc_get64(identity + 16) },
    .journal = { .name = canonical, .device = root.device } };
  if (!worker_root(&root, "worker-") || !worker_profile_current(&plan) || !worker_absent(3, name)) return 1;
  snprintf(canonical, sizeof(canonical), "%s.checkout-v1", name);
  int journal = openat(3, canonical, O_CREAT | O_EXCL | O_RDWR | O_NOFOLLOW, 0600);
  if (journal < 0) {
    /* Only this syscall can report a pre-creation refusal. */
    uint32_t error = (uint32_t)errno;
    return !worker_profile_current(&plan) || write_exact(1, "R", 1) || write_u32(error);
  }
  bool ok = worker_allocate(&plan, journal, receipt);
  return close(journal) || !ok || write_exact(1, receipt, sizeof(receipt));
}

/* A standalone journal claim has zero root identity. It may never walk,
 * claim or retire a checkout, including when resuming after a rename. */
static bool worker_retire_intent(worker_plan *plan, const char *canonical, const struct stat *journal) {
  worker_intent claim;
  const char *root = plan->items[0].name;
  off_t size = journal->st_size - 160 * plan->pending;
  char saved[96] = {0}, expected[96], slot[96];
  if (plan->pending > 1 || size < 80 || size >= (off_t)sizeof(saved) ||
      pread(4, saved, (size_t)size, 0) != size || memcmp(saved, "allocate-root ", 14)) return false;
  char *end;
  long pid = strtol(saved + 14, &end, 10);
  if (pid <= 1 || pid > INT_MAX || *end != ' ' ||
      worker_record(plan, (pid_t)pid, false, expected) != size || memcmp(saved, expected, (size_t)size) ||
      !kill((pid_t)pid, 0) || errno != ESRCH || !worker_absent(3, root)) return false;
  if (plan->pending) {
    if (!worker_read_claim(plan, size, &claim) || claim.bytes[8] != 'j' ||
        lc_get64(claim.bytes + 96) || lc_get64(claim.bytes + 104)) return false;
  } else if (strcmp(canonical, plan->journal.name) ||
             !worker_begin(plan, 'j', journal, &claim, slot)) return false;
  return worker_absent(3, root) && worker_finish_journal(plan, canonical, &claim) && worker_absent(3, root);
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
    if (!worker_root(plan->items, "worker-")) return false;
    if (plan->mode == 'J') return worker_retire_intent(plan, canonical, &journal);
    return worker_resume_root(plan, canonical, journal.st_size);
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
static int run_worker_allocation(void) { return 1; }
static int run_worker_retirement(void) { return 1; }
#endif
#endif
