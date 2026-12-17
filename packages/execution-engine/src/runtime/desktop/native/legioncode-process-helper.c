/* Trusted POSIX lifetime guardian. Not a lifecycle/event producer.
 *
 * CLI: --timeout-ms N [--term-grace-ms N] [--cwd-fd 5] [--cwd-relative PATH]
 *      [--lease-fd 6 [--common-dir-fd 7 --common-lease-fd 8 --git-metadata-identity ID]]
 *      [--git-start-deadline-ns N] (paired writer fences only)
 *      --profile TRUSTED_SEATBELT_PROFILE -- /absolute/executable [argv...]
 * Lock-only CLI: --acquire-lease-fd 6 --root-fd 5 --namespace-fd 7
 *                --initialize-empty 1|0 [--git-common-fence]
 *                (1 only for the owner's actual O_EXCL inode).
 * --probe-writer-intent validates the actual Darwin identity/signaling ABI.
 * FD3: G releases the pipe-gated child after its started receipt; C/other bytes
 *      cancel; EOF means owner loss. FD4: trusted NDJSON v1 receipts only.
 * FD5: optional granted directory. FD6: shared writer-fence open description.
 * FD7/8 optionally carry the common Git directory and its independent fence.
 * The child closes writer descriptors before readiness and all directory
 * descriptors before policy exec.
 * Lease ownership ends only by close, never LOCK_UN or unlink.
 *
 * Only a terminal receipt following exact-child waitpid proves reaping. Missing
 * receipt/abnormal guardian death must never be interpreted as quiescence.
 * Terminal preStart:true means no complete started receipt and no G release.
 */
#if defined(__APPLE__)
#define _DARWIN_C_SOURCE 1
#else
#define _POSIX_C_SOURCE 200809L
#endif

#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#if defined(__APPLE__)
#include <mach/mach_time.h>
#endif
#include <poll.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#include "legioncode-child-intent.h"
#include "legioncode-git-metadata-layout.h"

#define CONTROL_FD 3
#define STATUS_FD 4
#define ROOT_FD 5
#define LEASE_FD 6
#define NAMESPACE_FD 7
#define COMMON_DIR_FD 7 /* In execution mode, not lock-only acquisition. */
#define COMMON_LEASE_FD 8
#define MAX_TIMEOUT_MS UINT64_C(86400000)
#define MAX_GRACE_MS UINT64_C(5000)

static volatile sig_atomic_t guardian_signal;

static void request_shutdown(int value) { guardian_signal = value; }

static bool number(const char *text, uint64_t maximum, uint64_t *value) {
  const unsigned char *cursor = (const unsigned char *)text;
  uint64_t parsed = 0;
  if (*cursor == '\0') return false;
  for (; *cursor != '\0'; ++cursor) {
    unsigned int digit;
    if (*cursor < '0' || *cursor > '9') return false;
    digit = (unsigned int)(*cursor - '0');
    if (parsed > (maximum - digit) / 10) return false;
    parsed = parsed * 10 + digit;
  }
  if (parsed == 0 || parsed > maximum) return false;
  *value = parsed;
  return true;
}

static bool monotonic_ms(uint64_t *value) {
  struct timespec now;
  if (clock_gettime(CLOCK_MONOTONIC, &now) != 0 || now.tv_sec < 0) return false;
  *value = (uint64_t)now.tv_sec * UINT64_C(1000) +
           (uint64_t)now.tv_nsec / UINT64_C(1000000);
  return true;
}

static bool git_start_deadline_open(uint64_t deadline) {
  if (deadline == 0) return true;
#if defined(__APPLE__)
  /* The packaged Node libuv converts this same suspend-inclusive clock to ns. */
  mach_timebase_info_data_t scale;
  if (mach_timebase_info(&scale) != KERN_SUCCESS || scale.numer == 0 || scale.denom == 0)
    return false;
  uint64_t ticks = mach_continuous_time();
  return ticks <= UINT64_MAX / scale.numer && ticks * scale.numer / scale.denom < deadline;
#else
  return false;
#endif
}

static bool configure_pipe(int descriptor, bool writer) {
  struct stat info;
  int flags = fcntl(descriptor, F_GETFL);
  int descriptor_flags = fcntl(descriptor, F_GETFD);
  if (flags < 0 || descriptor_flags < 0 || fstat(descriptor, &info) != 0)
    return false;
  if (!S_ISFIFO(info.st_mode) && !S_ISSOCK(info.st_mode)) return false;
  if ((writer && (flags & O_ACCMODE) == O_RDONLY) ||
      (!writer && (flags & O_ACCMODE) == O_WRONLY)) return false;
  return fcntl(descriptor, F_SETFL, flags | O_NONBLOCK) == 0 &&
         fcntl(descriptor, F_SETFD, descriptor_flags | FD_CLOEXEC) == 0;
}

/* Receipts fit PIPE_BUF. Never block the deadline on an absent/slow reader. */
static bool receipt(const char *data, size_t size) {
  ssize_t written;
  do { written = write(STATUS_FD, data, size); } while (written < 0 && errno == EINTR);
  return written >= 0 && (size_t)written == size;
}

static bool started(pid_t child) {
  char data[128];
  int size = snprintf(data, sizeof(data),
    "{\"v\":1,\"event\":\"started\",\"pid\":%ld,\"gated\":true}\n", (long)child);
  return size > 0 && (size_t)size < sizeof(data) && receipt(data, (size_t)size);
}

static bool terminal(pid_t child, int status, const char *reason, bool pre_start) {
  const char *phase = pre_start ? ",\"preStart\":true" : "";
  char data[256];
  int size;
  if (WIFEXITED(status)) {
    size = snprintf(data, sizeof(data),
      "{\"v\":1,\"event\":\"terminal\",\"pid\":%ld,\"reason\":\"%s\","
      "\"wait\":\"exited\",\"exitCode\":%d,\"signal\":null%s}\n",
      (long)child, reason, WEXITSTATUS(status), phase);
  } else if (WIFSIGNALED(status)) {
    size = snprintf(data, sizeof(data),
      "{\"v\":1,\"event\":\"terminal\",\"pid\":%ld,\"reason\":\"%s\","
      "\"wait\":\"signaled\",\"exitCode\":null,\"signal\":%d%s}\n",
      (long)child, reason, WTERMSIG(status), phase);
  } else return false;
  return size > 0 && (size_t)size < sizeof(data) && receipt(data, (size_t)size);
}

static bool set_handler(int value, void (*handler)(int)) {
  struct sigaction action;
  memset(&action, 0, sizeof(action));
  action.sa_handler = handler;
  if (sigemptyset(&action.sa_mask) != 0) return false;
  return sigaction(value, &action, NULL) == 0;
}

/* Caller retains the same open-file description, not a reopened pathname.
 * Closing this helper's duplicate must not explicitly unlock the caller's fence. */
static int acquire_lease(void) {
  struct stat info;
  int flags = fcntl(LEASE_FD, F_GETFD);
  if (flags < 0 || fstat(LEASE_FD, &info) != 0 || !S_ISREG(info.st_mode) ||
      fcntl(LEASE_FD, F_SETFD, flags | FD_CLOEXEC) != 0) return 70;
  return lc_writer_lock(LEASE_FD);
}

static int lease_only(bool initialize_empty, bool common_git) {
  const char *state;
  char data[128];
  int outcome, size;
  if (!configure_pipe(STATUS_FD, true) || !set_handler(SIGPIPE, SIG_IGN)) return 64;
  struct stat existing;
  /* A wrong common descriptor must be rejected before either a busy receipt
   * or a byte0 lock. The writer codec checks the same named custody again. */
  if (fstat(LEASE_FD, &existing) || !S_ISREG(existing.st_mode) ||
      (common_git && !lc_named_common_writer_fence(LEASE_FD, ROOT_FD, NAMESPACE_FD, &existing))) outcome = 70;
  else if (existing.st_size == 0 && !initialize_empty) outcome = 75;
  else outcome = acquire_lease();
  // Existing empty state is not historical child-exclusion proof. The busy
  // result above took no new OFD lock, including during concurrent fresh init.
  lc_writer_fence_kind kind = common_git ? LC_WRITER_GIT_COMMON : LC_WRITER_WORKSPACE;
  if (outcome == 0 && !lc_intent_acquire(LEASE_FD, ROOT_FD, NAMESPACE_FD, initialize_empty, kind)) outcome = 70;
  if (common_git && close(LEASE_FD) && !outcome) outcome = 70;
  state = outcome == 0 ? "acquired" : (outcome == 75 ? "busy" : "error");
  size = snprintf(data, sizeof(data),
    "{\"v\":2,\"event\":\"lease\",\"state\":\"%s\",\"intentVersion\":1%s}\n",
    state, common_git ? ",\"fenceRole\":\"git-common\"" : "");
  if (size <= 0 || (size_t)size >= sizeof(data) || !receipt(data, (size_t)size)) outcome = 74;
  if (!common_git) (void)close(LEASE_FD);
  (void)close(STATUS_FD);
  return outcome;
}

static int intent_probe(void) {
  if (!configure_pipe(STATUS_FD, true) || !set_handler(SIGPIPE, SIG_IGN) || !lc_intent_probe()) return 70;
  const char frame[] = "{\"v\":2,\"event\":\"intent_probe\",\"state\":\"supported\",\"intentVersion\":1}\n";
  return receipt(frame, sizeof(frame) - 1) ? 0 : 74;
}

static bool private_pipe(int descriptors[2], bool nonblocking_reader) {
  int original[2];
  if (pipe(original)) return false;
  descriptors[0] = fcntl(original[0], F_DUPFD_CLOEXEC, NAMESPACE_FD + 1);
  descriptors[1] = fcntl(original[1], F_DUPFD_CLOEXEC, NAMESPACE_FD + 1);
  (void)close(original[0]); (void)close(original[1]);
  if (descriptors[0] < 0 || descriptors[1] < 0) goto failed;
  for (unsigned int i = 0; i < 2; ++i) {
    int flags = fcntl(descriptors[i], F_GETFD);
    if (flags < 0 || fcntl(descriptors[i], F_SETFD, flags | FD_CLOEXEC)) goto failed;
  }
  if (nonblocking_reader) {
    int flags = fcntl(descriptors[0], F_GETFL);
    if (flags < 0 || fcntl(descriptors[0], F_SETFL, flags | O_NONBLOCK)) goto failed;
  }
  return true;
failed:
  if (descriptors[0] >= 0) (void)close(descriptors[0]);
  if (descriptors[1] >= 0) (void)close(descriptors[1]);
  return false;
}

static void signal_child(pid_t child, int value) {
  /* Unreaped direct-child PID cannot be reused, even after exec/setsid. */
  while (kill(child, value) != 0 && errno == EINTR) {}
}

static bool valid_relative_directory(const char *relative) {
  const char *component = relative;
  if (relative == NULL || relative[0] == '\0' || relative[0] == '/' ||
      strlen(relative) > 4096 || strchr(relative, '\\') != NULL) return false;
  for (const char *cursor = relative;; ++cursor) {
    if (*cursor == '/' || *cursor == '\0') {
      size_t size = (size_t)(cursor - component);
      if (size == 0 || size > 255 ||
          (size == 1 && component[0] == '.') ||
          (size == 2 && component[0] == '.' && component[1] == '.')) return false;
      if (*cursor == '\0') return true;
      component = cursor + 1;
    }
  }
}

/* Anchor every component to the inherited directory; never reopen its pathname. */
static bool enter_root(const char *relative) {
  int current = ROOT_FD;
  const char *cursor = relative;
  if (relative != NULL) {
    while (*cursor != '\0') {
      char component[256];
      const char *end = strchr(cursor, '/');
      size_t size = end == NULL ? strlen(cursor) : (size_t)(end - cursor);
      int next;
      memcpy(component, cursor, size);
      component[size] = '\0';
      do { next = openat(current, component, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC); }
      while (next < 0 && errno == EINTR);
      if (current != ROOT_FD) (void)close(current);
      if (next < 0) return false;
      current = next;
      cursor += size;
      if (*cursor == '/') ++cursor;
    }
  }
  {
    bool entered = fchdir(current) == 0;
    if (current != ROOT_FD) (void)close(current);
    return entered;
  }
}

/* The private paired loan only accompanies the app-server native Git prefix. */
static const char *paired_git_directory(int argc, char **argv, int target) {
  static const char *const config[] = {
    "--no-replace-objects", "-c", "maintenance.auto=false", "-c", "gc.auto=0",
    "-c", "core.fsmonitor=false",
  };
  int index = target + 1;
  for (size_t i = 0; i < sizeof(config) / sizeof(config[0]); ++i) {
    if (index >= argc || strcmp(argv[index++], config[i])) return NULL;
  }
  static const char prefix[] = "--git-dir=";
  if (argc - index < 3 || strncmp(argv[index], prefix, sizeof(prefix) - 1) ||
      strcmp(argv[index + 1], "--work-tree=.")) return NULL;
  const char *directory = argv[index] + sizeof(prefix) - 1;
  return directory[0] == '/' && strlen(directory) <= LC_GIT_METADATA_PATH_BYTES ? directory : NULL;
}

static bool paired_git_association_current(const char *identity, const char *directory) {
  struct git_metadata layout;
  if (resolve_git_metadata(ROOT_FD, &layout, &guardian_signal)) return false;
  struct stat held;
  char held_path[LC_GIT_METADATA_PATH_BYTES + 1];
  bool current = !strcmp(identity, layout.identity) &&
    !strcmp(directory, layout.directory_path) &&
    !fstat(COMMON_DIR_FD, &held) && S_ISDIR(held.st_mode) &&
    metadata_same(&held, &layout.common_stat) &&
    !metadata_path(COMMON_DIR_FD, held_path) && !strcmp(held_path, layout.common_path);
  return !metadata_close(&layout) && current;
}

static void child_exec(char **arguments, bool use_root, const char *relative,
                       long descriptor_limit, int start_fd, int ready_fd,
                       uint64_t git_start_deadline, const char *git_identity,
                       const char *git_directory) {
  sigset_t empty;
  if (!set_handler(SIGPIPE, SIG_DFL) || !set_handler(SIGTERM, SIG_DFL) ||
      !set_handler(SIGINT, SIG_DFL) || !set_handler(SIGHUP, SIG_DFL) ||
      !set_handler(SIGCHLD, SIG_DFL) || sigemptyset(&empty) != 0 ||
      sigprocmask(SIG_SETMASK, &empty, NULL) != 0) _exit(126);
  (void)close(CONTROL_FD);
  (void)close(STATUS_FD);
  if (close(LEASE_FD) && git_identity) _exit(126);
  if (git_identity && close(COMMON_LEASE_FD)) _exit(126);
  if (use_root && !enter_root(relative)) _exit(126);
  if (!git_identity) (void)close(ROOT_FD);
  for (long descriptor = LEASE_FD + 1; descriptor < descriptor_limit; ++descriptor) {
    if (descriptor == start_fd || descriptor == ready_fd ||
        (git_identity && (descriptor == COMMON_DIR_FD || descriptor == COMMON_LEASE_FD))) continue;
    (void)close((int)descriptor);
  }
  if (git_identity && !paired_git_association_current(git_identity, git_directory)) _exit(126);
  /* The only start writer belongs to the guardian. Its death closes the pipe:
   * a SIGCONT cannot bypass this gate or turn unknown intent into execution. */
  unsigned char command = 'R'; ssize_t count;
  do { count = write(ready_fd, &command, 1); } while (count < 0 && errno == EINTR);
  (void)close(ready_fd);
  if (count != 1) _exit(126);
  do { count = read(start_fd, &command, 1); } while (count < 0 && errno == EINTR);
  (void)close(start_fd);
  if (count != 1 || command != 'G' || !git_start_deadline_open(git_start_deadline)) _exit(126);
  /* The guard process stays responsive to Stop while this original fork
   * checks the association again. No held authority reaches the executable. */
  if (git_identity &&
      (!paired_git_association_current(git_identity, git_directory) ||
       close(ROOT_FD) || close(COMMON_DIR_FD) || !git_start_deadline_open(git_start_deadline)))
    _exit(126);
  execv("/usr/bin/sandbox-exec", arguments);
  _exit(127);
}

static bool bind_common_fence(const lc_child_intent *root_header) {
  lc_child_intent common_header;
  struct stat lease;
  if (fstat(COMMON_LEASE_FD, &lease) || !S_ISREG(lease.st_mode) ||
      lease.st_nlink != 1 || lease.st_uid != geteuid() || (lease.st_mode & 0777) != 0600 ||
      !lc_borrowed_header(COMMON_LEASE_FD, COMMON_DIR_FD, &common_header))
    return false;
  /* H binds directory, namespace and lease to their device/inode pairs. */
  if (memcmp(root_header->bytes + 40, common_header.bytes + 40, 16) ||
      !memcmp(root_header->bytes + 24, common_header.bytes + 24, 16) ||
      !memcmp(root_header->bytes + 56, common_header.bytes + 56, 16))
    return false;
  return fcntl(COMMON_DIR_FD, F_SETFD, FD_CLOEXEC) == 0 &&
         fcntl(COMMON_LEASE_FD, F_SETFD, FD_CLOEXEC) == 0;
}

static bool same_child(const lc_child_intent *root, const lc_child_intent *common) {
  /* Compare boot, PID, unique lifetime and exec version, excluding log ordinals. */
  return !memcmp(root->bytes + 72, common->bytes + 72, 56) &&
         !memcmp(root->bytes + 136, common->bytes + 136, 8);
}

static bool complete_reaped_child(const lc_child_intent *intent,
                                 const lc_child_intent *common_intent) {
  bool root_closed = intent == NULL || lc_intent_complete(LEASE_FD, intent);
  bool common_closed = common_intent == NULL || lc_intent_complete(COMMON_LEASE_FD, common_intent);
  return root_closed && common_closed;
}

int main(int argc, char **argv) {
  uint64_t timeout = 0, grace = 250, now = 0, deadline, kill_at = 0;
  uint64_t git_start_deadline = 0;
  const char *profile = NULL, *reason = NULL, *cwd_relative = NULL;
  const char *git_identity = NULL, *git_directory = NULL;
  bool use_root = false, use_lease = false, grace_seen = false;
  bool use_common_directory = false, use_common_lease = false;
  bool stopped = false, announced = false, go = false, resumed = false;
  bool terminating = false, killed = false, status_ok = true;
  bool intent_written = false, common_intent_written = false;
  lc_child_intent intent, common_intent;
  int start_pipe[2] = {-1, -1}, ready_pipe[2] = {-1, -1};
  int target = 0, status = 0;
  pid_t child;
  long descriptor_limit;
  char **arguments;
  sigset_t empty;

  if (argc == 2 && strcmp(argv[1], "--probe-writer-intent") == 0) return intent_probe();
  if ((argc == 9 || (argc == 10 && strcmp(argv[9], "--git-common-fence") == 0)) &&
      strcmp(argv[1], "--acquire-lease-fd") == 0 && strcmp(argv[2], "6") == 0 &&
      strcmp(argv[3], "--root-fd") == 0 && strcmp(argv[4], "5") == 0 &&
      strcmp(argv[5], "--namespace-fd") == 0 && strcmp(argv[6], "7") == 0 &&
      strcmp(argv[7], "--initialize-empty") == 0 &&
      (strcmp(argv[8], "0") == 0 || strcmp(argv[8], "1") == 0))
    return lease_only(strcmp(argv[8], "1") == 0, argc == 10);

  for (int index = 1; index < argc; ++index) {
    if (strcmp(argv[index], "--") == 0) { target = index + 1; break; }
    if (index + 1 >= argc) return 64;
    if (strcmp(argv[index], "--timeout-ms") == 0 && timeout == 0) {
      if (!number(argv[++index], MAX_TIMEOUT_MS, &timeout)) return 64;
    } else if (strcmp(argv[index], "--git-start-deadline-ns") == 0 && git_start_deadline == 0) {
      if (!number(argv[++index], UINT64_MAX, &git_start_deadline)) return 64;
    } else if (strcmp(argv[index], "--term-grace-ms") == 0 && !grace_seen) {
      if (!number(argv[++index], MAX_GRACE_MS, &grace)) return 64;
      grace_seen = true;
    } else if (strcmp(argv[index], "--cwd-fd") == 0 && !use_root) {
      if (strcmp(argv[++index], "5") != 0) return 64;
      use_root = true;
    } else if (strcmp(argv[index], "--cwd-relative") == 0 && cwd_relative == NULL) {
      cwd_relative = argv[++index];
    } else if (strcmp(argv[index], "--lease-fd") == 0 && !use_lease) {
      if (strcmp(argv[++index], "6") != 0) return 64;
      use_lease = true;
    } else if (strcmp(argv[index], "--common-dir-fd") == 0 && !use_common_directory) {
      if (strcmp(argv[++index], "7") != 0) return 64;
      use_common_directory = true;
    } else if (strcmp(argv[index], "--common-lease-fd") == 0 && !use_common_lease) {
      if (strcmp(argv[++index], "8") != 0) return 64;
      use_common_lease = true;
    } else if (strcmp(argv[index], "--git-metadata-identity") == 0 && git_identity == NULL) {
      git_identity = argv[++index];
    } else if (strcmp(argv[index], "--profile") == 0 && profile == NULL) {
      profile = argv[++index];
    } else return 64;
  }
  if (timeout == 0 || profile == NULL || profile[0] == '\0' ||
      strlen(profile) > 65536 || target <= 0 || target >= argc ||
      argv[target][0] != '/' ||
      use_common_directory != use_common_lease || (use_common_lease && !use_lease) ||
      use_common_lease != (git_identity != NULL) ||
      (git_start_deadline != 0 && !use_common_lease) ||
      (cwd_relative != NULL && (!use_root || !valid_relative_directory(cwd_relative)))) return 64;
  if (git_identity && (!git_identity[0] || strlen(git_identity) > METADATA_ID_BYTES || cwd_relative != NULL ||
      (git_directory = paired_git_directory(argc, argv, target)) == NULL)) return 64;
  if (!configure_pipe(CONTROL_FD, false) || !configure_pipe(STATUS_FD, true)) return 64;
  if (use_root) {
    struct stat directory;
    if (fstat(ROOT_FD, &directory) != 0 || !S_ISDIR(directory.st_mode)) return 64;
  }
  if (use_lease) {
    lc_child_intent header;
    if (!use_root || !lc_borrowed_header(LEASE_FD, ROOT_FD, &header)) return 70;
    int outcome = acquire_lease();
    if (outcome != 0) return outcome;
    if (use_common_lease && !bind_common_fence(&header)) return 70;
  }
  descriptor_limit = sysconf(_SC_OPEN_MAX);
  if (descriptor_limit < ROOT_FD + 1 || descriptor_limit > INT_MAX ||
      (use_common_lease && descriptor_limit <= COMMON_LEASE_FD)) return 70;
  if (!set_handler(SIGPIPE, SIG_IGN) || !set_handler(SIGCHLD, SIG_DFL) ||
      !set_handler(SIGTERM, request_shutdown) || !set_handler(SIGINT, request_shutdown) ||
      !set_handler(SIGHUP, request_shutdown) || sigemptyset(&empty) != 0 ||
      sigprocmask(SIG_SETMASK, &empty, NULL) != 0 || !monotonic_ms(&now)) return 70;
  deadline = now + timeout;
  arguments = calloc((size_t)(argc - target) + 4, sizeof(*arguments));
  if (arguments == NULL) return 70;
  arguments[0] = (char *)"/usr/bin/sandbox-exec";
  arguments[1] = (char *)"-p";
  arguments[2] = (char *)profile;
  for (int index = target; index < argc; ++index) arguments[index - target + 3] = argv[index];

  if (!private_pipe(start_pipe, false)) { free(arguments); return 71; }
  if (!private_pipe(ready_pipe, true)) {
    (void)close(start_pipe[0]); (void)close(start_pipe[1]); free(arguments); return 71;
  }
  child = fork();
  if (child < 0) {
    for (unsigned int i = 0; i < 2; ++i) { (void)close(start_pipe[i]); (void)close(ready_pipe[i]); }
    free(arguments); return 71;
  }
  if (child == 0) {
    (void)close(start_pipe[1]); (void)close(ready_pipe[0]);
    child_exec(arguments, use_root, cwd_relative, descriptor_limit,
               start_pipe[0], ready_pipe[1], git_start_deadline, git_identity, git_directory);
  }
  (void)close(start_pipe[0]); (void)close(ready_pipe[1]);
  free(arguments);

  for (;;) {
    pid_t observed = waitpid(child, &status, WNOHANG);
    if (observed == child) {
      if (WIFEXITED(status) || WIFSIGNALED(status)) break;
    } else if (observed < 0 && errno != EINTR) {
      /* No terminal receipt without an actual terminal wait result. */
      if (errno != ECHILD) {
        signal_child(child, SIGKILL);
        do { observed = waitpid(child, &status, 0); } while (observed < 0 && errno == EINTR);
        if (observed == child && (WIFEXITED(status) || WIFSIGNALED(status))) {
          if (complete_reaped_child(intent_written ? &intent : NULL,
                                    common_intent_written ? &common_intent : NULL))
            (void)terminal(child, status, "guardian_error", !announced);
        }
      }
      return 71;
    }
    if (!stopped && !announced && !terminating) {
      unsigned char ready; ssize_t count = read(ready_pipe[0], &ready, 1);
      if (count == 1 && ready == 'R') stopped = true;
      else if (count == 0 || (count < 0 && errno != EAGAIN && errno != EWOULDBLOCK && errno != EINTR)) reason = "guardian_error";
    }
    if (stopped && !announced && !terminating && reason == NULL) {
      if (use_lease) {
        if (lc_intent_begin(LEASE_FD, ROOT_FD, child, &intent)) intent_written = true;
        else { status_ok = false; reason = "guardian_error"; }
      }
      if (reason == NULL && use_common_lease) {
        /* Both original intents must be durable before START lets the host send
         * G. Failed/partial appends get no G and remain recoverable in their WAL. */
        common_intent_written = lc_intent_begin(COMMON_LEASE_FD, COMMON_DIR_FD, child, &common_intent);
        if (!intent_written || !common_intent_written || !same_child(&intent, &common_intent)) {
          status_ok = false; reason = "guardian_error";
        }
      }
      if (reason == NULL) {
        if (started(child)) announced = true;
        else { status_ok = false; reason = "guardian_error"; }
      }
    }
    if (!terminating && reason == NULL) {
      unsigned char commands[32];
      ssize_t count = read(CONTROL_FD, commands, sizeof(commands));
      if (count == 0) reason = "owner_lost";
      else if (count > 0) {
        for (ssize_t index = 0; index < count; ++index) {
          if (commands[index] == 'G' && announced && !resumed && !go) go = true;
          else reason = "cancelled";
        }
      } else if (errno != EAGAIN && errno != EWOULDBLOCK && errno != EINTR) reason = "guardian_error";
    }
    if (!monotonic_ms(&now)) {
      reason = "guardian_error";
      terminating = true;
      killed = true;
      signal_child(child, SIGKILL);
    }
    if (!terminating) {
      if (reason == NULL && guardian_signal != 0) reason = "guardian_signal";
      if (reason == NULL && now >= deadline) reason = "deadline";
      if (reason == NULL && !resumed && !git_start_deadline_open(git_start_deadline))
        reason = "deadline";
      if (reason != NULL) {
        terminating = true;
        kill_at = now + grace;
        signal_child(child, SIGTERM);
        /* TERM must also reach a stopped child, including the initial gate. */
        signal_child(child, SIGCONT);
      } else if (stopped && go && !resumed) {
        const unsigned char start = 'G'; ssize_t count;
        do { count = write(start_pipe[1], &start, 1); } while (count < 0 && errno == EINTR);
        (void)close(start_pipe[1]); start_pipe[1] = -1;
        if (count == 1) resumed = true;
        else { status_ok = false; reason = "guardian_error"; }
      }
    }
    if (terminating && !killed && now >= kill_at) {
      killed = true;
      signal_child(child, SIGKILL);
    }
    {
      struct pollfd control = { terminating ? -1 : CONTROL_FD, POLLIN | POLLHUP | POLLERR, 0 };
      uint64_t next = terminating ? (killed ? now + 25 : kill_at) : deadline;
      int delay = next > now ? (int)((next - now) > 25 ? 25 : next - now) : 0;
      if (poll(&control, 1, delay) < 0 && errno != EINTR && !terminating) reason = "guardian_error";
    }
  }
  /* waitpid has reaped the exact direct child. Output never comes from it. */
  if (start_pipe[1] >= 0) (void)close(start_pipe[1]);
  (void)close(ready_pipe[0]);
  if (!complete_reaped_child(intent_written ? &intent : NULL,
                             common_intent_written ? &common_intent : NULL)) return 74;
  if (!terminal(child, status, reason == NULL ? "exited" : reason, !announced)) status_ok = false;
  (void)close(CONTROL_FD);
  (void)close(STATUS_FD);
  if (close(ROOT_FD) && use_common_lease) status_ok = false;
  if (use_common_lease) {
    if (close(COMMON_DIR_FD)) status_ok = false;
    if (close(COMMON_LEASE_FD)) status_ok = false;
  }
  /* Reaping precedes the guardian's final fence close; never call LOCK_UN. */
  if (close(LEASE_FD) && use_common_lease) status_ok = false;
  return status_ok ? 0 : 74;
}
