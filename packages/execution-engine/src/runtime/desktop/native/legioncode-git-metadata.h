#include "legioncode-git-metadata-layout.h"

struct git_storage {
  char paths[7][MAX_PATH_BYTES + 1], identity[METADATA_ID_BYTES + 1];
};
/* This is a bounded names/stat walk, never a pack or loose-object content read.
 * Association-only queries do not scan storage. Concurrent namespace changes
 * remain subject to the approved trusted-host contract, not an atomic snapshot. */
static int metadata_walk(int directory, unsigned int depth, unsigned int *records) {
  if (depth > 16) return -1;
  int copy = openat(directory, ".", O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
  if (copy < 0) return -1;
  DIR *stream = fdopendir(copy); if (!stream) { close(copy); return -1; }
  int result = 0;
  for (;;) {
    if (stopped) { result = -1; break; }
    errno = 0; struct dirent *entry = readdir(stream);
    if (!entry) { if (errno) result = -1; break; }
    if (!strcmp(entry->d_name, ".") || !strcmp(entry->d_name, "..")) continue;
    struct stat value;
    if (++*records > 100000 || fstatat(directory, entry->d_name, &value, AT_SYMLINK_NOFOLLOW)) { result = -1; break; }
    if (S_ISDIR(value.st_mode)) {
      int child = openat(directory, entry->d_name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
      struct stat opened;
      int bad = child < 0 || fstat(child, &opened) || !metadata_same(&value, &opened) || metadata_walk(child, depth + 1, records);
      if (child >= 0 && close(child)) bad = 1;
      if (bad) { result = -1; break; }
    } else if (!S_ISREG(value.st_mode)) { result = -1; break; }
  }
  if (closedir(stream)) result = -1;
  return result;
}
static int metadata_storage(const struct git_metadata *metadata, struct git_storage *storage, int scan) {
  memset(storage, 0, sizeof(*storage));
  int descriptors[7] = {-1, -1, -1, -1, -1, -1, -1}, result = -1;
  const char *names[] = {"objects", "objects/pack", "objects/info", "refs", "logs", "logs", "info"};
  struct stat reftable;
  if (!fstatat(metadata->common, "reftable", &reftable, AT_SYMLINK_NOFOLLOW) || errno != ENOENT) goto done;
  strcpy(storage->identity, "gitstorage-v1");
  for (size_t index = 0; index < 7; index++) {
    int base = index == 5 ? metadata->directory : metadata->common;
    const char *base_path = index == 5 ? metadata->directory_path : metadata->common_path;
    if (!*base_path || snprintf(storage->paths[index], sizeof(storage->paths[index]), "%s/%s", base_path, names[index]) >= (int)sizeof(storage->paths[index])) goto done;
    struct stat value; memset(&value, 0, sizeof(value));
    descriptors[index] = metadata_open_directory(base, names[index]);
    if (descriptors[index] < 0) {
      if (index < 4 || errno != ENOENT) goto done;
    } else if (fstat(descriptors[index], &value) || !S_ISDIR(value.st_mode)) goto done;
    /* Logs may be created by the first commit; validate their scope without
     * treating legitimate creation as replacement of an existing authority. */
    if ((index < 4 || index == 6) && metadata_append_identity(storage->identity, sizeof(storage->identity), &value)) goto done;
  }
  struct stat alternates;
  if (!fstatat(descriptors[2], "alternates", &alternates, AT_SYMLINK_NOFOLLOW)) {
    if (!S_ISREG(alternates.st_mode) || alternates.st_size != 0) goto done;
  } else if (errno != ENOENT) goto done;
  if (descriptors[6] >= 0) {
    struct stat grafts;
    if (!fstatat(descriptors[6], "grafts", &grafts, AT_SYMLINK_NOFOLLOW)) {
      if (!S_ISREG(grafts.st_mode) || grafts.st_size != 0) goto done;
    } else if (errno != ENOENT) goto done;
  }
  if (scan) {
    unsigned int records = 0;
    for (size_t index = 0; index < 7; index++) {
      if (index == 1 || index == 2 || (index == 5 && metadata_same(&metadata->directory_stat, &metadata->common_stat))) continue;
      if (descriptors[index] >= 0 && metadata_walk(descriptors[index], 0, &records)) goto done;
    }
  }
  result = 0;
done:
  for (size_t index = 0; index < 7; index++) if (descriptors[index] >= 0 && close(descriptors[index])) result = -1;
  return result;
}
static int inspect_git_metadata(int layout) {
  int mutation = layout && !strcmp(requested_path, ".git/mutation");
  if (strcmp(requested_path, ".git") && !mutation) return fail(1, "Invalid metadata inspection target");
  struct git_metadata metadata;
  if (resolve_git_metadata(3, &metadata, &stopped)) return fail(5, "Git metadata layout is unavailable or unsupported");
  int result = 1;
  /* Legacy I callers know no external metadata/protected-root graph. They must
   * remain ordinary-only until migrated to the protected G owner. */
  if (!layout && metadata.linked) {
    result = fail(5, "Linked metadata requires the private protected layout resolver"); goto done;
  }
  if (layout && (!*metadata.directory_path || !*metadata.common_path)) {
    result = fail(5, "Git metadata paths require native Darwin directory inspection"); goto done;
  }
  struct git_storage storage;
  if (mutation && metadata_storage(&metadata, &storage, 1)) {
    result = fail(5, "Writable Git storage is redirected, borrowed or unsupported"); goto done;
  }
  if (write_exact(1, layout ? "G" : "J", 1)) goto done;
  if (layout) {
    unsigned char linked = (unsigned char)metadata.linked;
    if (write_exact(1, &linked, 1)) goto done;
    const char *paths[] = {metadata.directory_path, metadata.common_path, metadata.backlink_path};
    for (size_t index = 0; index < 3; index++)
      if (write_u32((uint32_t)strlen(paths[index])) || write_exact(1, paths[index], strlen(paths[index]))) goto done;
  }
  if (write_u32((uint32_t)strlen(metadata.identity)) || write_exact(1, metadata.identity, strlen(metadata.identity))) goto done;
  if (layout) {
    unsigned char present = (unsigned char)mutation;
    if (write_exact(1, &present, 1)) goto done;
    if (mutation) {
      for (size_t index = 0; index < 7; index++)
        if (write_u32((uint32_t)strlen(storage.paths[index])) || write_exact(1, storage.paths[index], strlen(storage.paths[index]))) goto done;
      if (write_u32((uint32_t)strlen(storage.identity)) || write_exact(1, storage.identity, strlen(storage.identity))) goto done;
    }
  }
  result = 0;
done:
  if (metadata_close(&metadata)) result = 2;
  return result;
}
