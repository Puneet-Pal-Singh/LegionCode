#ifndef LEGIONCODE_WORKER_CLAIMS_H
#define LEGIONCODE_WORKER_CLAIMS_H

/* One synced intent precedes each exclusive rename. Ordinary claims are
 * truncated only after the destination is durably absent. The root intent
 * remains under the final journal intent so both crash windows retain the
 * original root identity. No source paths or contents enter this trailer. */
typedef struct { unsigned char bytes[160]; } worker_intent;

static bool worker_refresh(worker_plan *plan, off_t size) {
  struct stat st;
  if (fsync(4) || fstat(4, &st) || st.st_size != size ||
      !worker_matches(&plan->journal, &st, true, true)) return false;
  plan->journal.change = worker_ns(st.st_ctimespec);
  return worker_current(plan);
}

static void worker_slot(const worker_intent *claim, const char *journal, char slot[96]) {
  size_t start = (size_t)snprintf(slot, 96, "%s", claim->bytes[8] == 'j' ? journal : ".worker-retire-");
  if (claim->bytes[8] == 'j') slot[start++] = '.';
  for (unsigned i = 0; i < 24; ++i) snprintf(slot + start + i * 2, 3, "%02x", claim->bytes[9 + i]);
}

static bool worker_begin(worker_plan *plan, unsigned char kind, const struct stat *st,
                         worker_intent *claim, char slot[96]) {
  struct stat journal;
  if (!worker_current(plan) || fstat(4, &journal) || journal.st_size < 67 ||
      journal.st_size > 12 * 1024 * 1024 + 160) return false;
  unsigned char *p = claim->bytes;
  memset(p, 0, sizeof(*claim));
  memcpy(p, "LCWCLAIM", 8);
  p[8] = kind;
  arc4random_buf(p + 9, 24);
  lc_put64(p + 40, st->st_ino);
  lc_put64(p + 48, worker_ns(st->st_birthtimespec));
  lc_put64(p + 56, st->st_mode);
  lc_put64(p + 64, st->st_size);
  lc_put64(p + 72, worker_ns(st->st_mtimespec));
  lc_put64(p + 80, plan->journal.inode);
  lc_put64(p + 88, plan->journal.birth);
  lc_put64(p + 96, plan->items[0].inode);
  lc_put64(p + 104, plan->items[0].birth);
  lc_put64(p + 112, plan->anchor.device);
  lc_put64(p + 120, journal.st_size);
  worker_slot(claim, plan->journal.name, slot);
  return worker_absent(3, slot) && CC_SHA256(p, 128, p + 128) &&
    pwrite(4, p, 160, journal.st_size) == 160 && worker_refresh(plan, journal.st_size + 160);
}

static bool worker_clear(worker_plan *plan, const worker_intent *claim) {
  off_t offset = (off_t)lc_get64(claim->bytes + 120);
  return !fsync(3) && worker_current(plan) && !ftruncate(4, offset) && worker_refresh(plan, offset);
}

static bool worker_read_claim(worker_plan *plan, off_t offset, worker_intent *claim) {
  unsigned char sum[32], *p = claim->bytes;
  return offset >= 67 && pread(4, p, 160, offset) == 160 && !memcmp(p, "LCWCLAIM", 8) &&
    CC_SHA256(p, 128, sum) && !memcmp(sum, p + 128, 32) &&
    lc_get64(p + 80) == plan->journal.inode && lc_get64(p + 88) == plan->journal.birth &&
    lc_get64(p + 112) == plan->anchor.device && lc_get64(p + 120) == (uint64_t)offset;
}

/* A missing slot is safe before rename or after unlink. A present slot must
 * still be the exact claimed object. Rename changes ctime, so also bind mode,
 * size and mtime, then compare current ctime on the held and named object. */
static bool worker_reconcile(worker_plan *plan, const worker_intent *claim) {
  const unsigned char *p = claim->bytes;
  char slot[96];
  worker_slot(claim, plan->journal.name, slot);
  worker_item item = { .name = slot, .device = plan->anchor.device, .inode = lc_get64(p + 40),
    .birth = lc_get64(p + 48), .directory = p[8] == 'd' || p[8] == 'r' };
  struct stat st;
  if (fstatat(3, slot, &st, AT_SYMLINK_NOFOLLOW)) return errno == ENOENT;
  if (!worker_matches(&item, &st, false, true) || (uint64_t)st.st_mode != lc_get64(p + 56) ||
      (uint64_t)st.st_size != lc_get64(p + 64) || worker_ns(st.st_mtimespec) != lc_get64(p + 72)) return false;
  item.change = worker_ns(st.st_ctimespec);
  int fd = openat(3, slot, O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_EXLOCK | (item.directory ? O_DIRECTORY : 0));
  if (fd < 0) return false;
  bool ok = (!item.directory || worker_empty(fd)) && worker_current(plan) &&
    worker_bound(3, &item, fd, false) && !unlinkat(3, slot, item.directory ? AT_REMOVEDIR : 0) &&
    worker_absent(3, slot);
  return !close(fd) && ok;
}

static bool worker_finish_journal(worker_plan *plan, const char *canonical, const worker_intent *claim) {
  char slot[96];
  worker_slot(claim, canonical, slot);
  if (!worker_current(plan) || lc_get64(claim->bytes + 40) != plan->journal.inode ||
      lc_get64(claim->bytes + 48) != plan->journal.birth) return false;
  if (!strcmp(plan->journal.name, canonical)) {
    if (renameatx_np(3, canonical, 3, slot, RENAME_EXCL)) return false;
  } else if (strcmp(plan->journal.name, slot)) return false;
  struct stat held, named;
  return !stopped && getppid() == plan->owner && worker_absent(3, canonical) &&
    worker_path(3, plan->profile) && !fstat(4, &held) &&
    (uint64_t)held.st_size == lc_get64(claim->bytes + 120) + 160 &&
    worker_matches(&plan->journal, &held, true, true) && !fstatat(3, slot, &named, AT_SYMLINK_NOFOLLOW) &&
    same_stat(&held, &named) && (plan->mode != 'J' || worker_absent(3, plan->items[0].name)) &&
    !unlinkat(3, slot, 0) && worker_absent(3, slot) && !fsync(3);
}

#endif
